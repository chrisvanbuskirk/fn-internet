import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { privateDirectory } from './credentials.js';
import { libraryFault, RefusedError } from './failures.js';
import { acquireRestoreLock, carryHostState, finishRestore, forgetPodcastChoices, holdLibrary, keepEverything, LIBRARY_FILE, lockXBudget, RESTORE_READY, RESTORING, sealLibraryFile, Store } from './store.js';
import type { BackupFile, LibraryBackup, RestoredBackup, RestoredLibrary } from './types.js';

const FOLDER = 'backups';
// A copy the app made before an upgrade or automatically on a schedule is a library backup like any other, and so is the
// library a restore set aside, which is how a restore is undone.
const NAMES = /^fn-internet-(chats-|auto-|before-restore-|before-upgrade-\d{1,4}-)?(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})\.(?:sqlite|ndjson)$/;
const AUTO_NAME = /^fn-internet-auto-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})\.sqlite$/;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const DB_AUX_SIDECARS = ['-wal', '-shm', '-journal'] as const;
const DB_SIDECARS = ['', ...DB_AUX_SIDECARS] as const;

export function isBackupFilename(name: string): boolean {
  return typeof name === 'string' && basename(name) === name && NAMES.test(name);
}

/** Confirms a backup path is a regular non-symlink SQLite file with a valid SQLite 3 header (rejecting 0-byte placeholders). */
export function isUsableSqliteBackup(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size < 4096) return false;
    const fd = openSync(path, constants.O_RDONLY);
    try {
      const header = Buffer.alloc(SQLITE_HEADER.length);
      return readSync(fd, header, 0, header.length, 0) === header.length && header.equals(SQLITE_HEADER);
    } finally { closeSync(fd); }
  } catch { return false; }
}

function assertNotSymlinkFile(path: string, missingMessage: string): void {
  let stat;
  try { stat = lstatSync(path); } catch { throw new RefusedError(missingMessage); }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new RefusedError('Backup files must be regular files, not links.');
}

/** People keep copies on another drive by linking this folder there, so a link to a folder is one. False when there's none yet. */
function assertDirectory(path: string): boolean {
  if (!existsSync(path)) return false;
  if (!statSync(path).isDirectory()) throw new RefusedError('The backups folder must be a folder.');
  return true;
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.(\d{3})Z$/, '-$1');
}

/** The destination is only ever chosen by the CLI. Everything else writes into the library's own folder. */
function destination(dataDir: string, name: string, out: string | undefined): string {
  if (!out) {
    const folder = join(dataDir, FOLDER);
    assertDirectory(folder);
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
  try {
    renameSync(partial, path);
  } catch (error) {
    // Do not leave a 0-byte placeholder behind if the rename fails (e.g. locked by an indexer/AV).
    try { rmSync(path, { force: true }); } catch { /* Best effort. */ }
    throw error;
  }
}

/** A consistent copy of the whole library, taken while others may be writing. It holds no credentials. */
export async function createBackup(store: Store, dataDir: string, now: Date, out?: string, options?: { automatic?: boolean }): Promise<LibraryBackup> {
  const prefix = options?.automatic ? 'fn-internet-auto-' : 'fn-internet-';
  let chosen = now;
  let path = destination(dataDir, `${prefix}${stamp(chosen)}.sqlite`, out);
  if (!out) {
    while (existsSync(path)) {
      chosen = new Date(chosen.getTime() + 1);
      path = destination(dataDir, `${prefix}${stamp(chosen)}.sqlite`, out);
    }
  }
  const partial = `${path}.${randomUUID()}.partial`;
  try {
    closeSync(openSync(partial, 'wx', 0o600));
    await store.backupTo(partial);
    const facts = sealLibraryFile(partial);
    moveIntoPlace(partial, path);
    return { kind: 'library', name: basename(path), path, bytes: statSync(path).size, createdAt: chosen.toISOString(), ...(options?.automatic ? { automatic: true } : {}), ...facts };
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Validate an optional user-chosen external backup copy folder (must be an existing non-symlink directory outside dataDir). */
export function checkedBackupFolder(folder: string, dataDir: string): string {
  const trimmed = folder.trim();
  if (!trimmed || trimmed.length > 4096 || /[\x00-\x1f]/.test(trimmed) || !isAbsolute(trimmed)) {
    throw new RefusedError('Choose an existing folder on this computer.');
  }
  const resolved = resolve(trimmed);
  const root = resolve(dataDir);
  if (resolved === root || resolved.startsWith(`${root}/`) || resolved.startsWith(`${root}\\`)) {
    throw new RefusedError('Choose a folder outside the library folder.');
  }
  let stat;
  try { stat = lstatSync(resolved); } catch { throw new RefusedError('That backup folder does not exist.'); }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new RefusedError('Choose a real folder, not a link or file.');
  return resolved;
}

/** Atomically copy a finished backup into an external folder (e.g. iCloud Drive or an external drive). */
export function copyBackupToFolder(backupPath: string, folder: string, dataDir: string): string {
  const targetDir = checkedBackupFolder(folder, dataDir);
  const name = basename(backupPath);
  if (!isBackupFilename(name)) throw new RefusedError('Invalid backup file name.');
  assertNotSymlinkFile(backupPath, 'That backup file no longer exists.');
  const target = join(targetDir, name);
  const partial = `${target}.${randomUUID()}.partial`;
  try {
    copyFileSync(backupPath, partial, constants.COPYFILE_EXCL);
    chmodSync(partial, 0o600);
    moveIntoPlace(partial, target);
    return target;
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Why the second copy wasn't made, beside a backup that was. The first copy is whole either way. */
export function secondCopyProblem(error: unknown): string {
  const why = libraryFault(error) === 'full' ? 'its disk is full'
    : error instanceof RefusedError || (error instanceof Error && 'code' in error && error.code === 'ENOENT') ? "it can't be found, or isn't a folder"
      : "it couldn't be written to";
  return `The last backup wasn't copied to the second folder, because ${why}. The backup itself is in the library's own folder.`;
}

/**
 * Remove only the oldest automatic backups beyond `keep`, leaving manual and pre-upgrade snapshots untouched.
 * `protect` guarantees a newly written backup is never pruned even if older files carry future-skewed timestamps.
 */
export function pruneAutomaticBackups(folder: string, keep: number, protect?: string): number {
  if (!existsSync(folder)) return 0;
  const max = Math.max(1, Math.floor(keep));
  const autos = readdirSync(folder)
    .filter(name => AUTO_NAME.test(name))
    .sort((a, b) => b.localeCompare(a));
  const kept = new Set<string>();
  if (protect && autos.includes(protect)) kept.add(protect);
  for (const name of autos) {
    if (kept.size >= max) break;
    kept.add(name);
  }
  let removed = 0;
  for (const name of autos) {
    if (kept.has(name)) continue;
    try { rmSync(join(folder, name), { force: true }); removed += 1; } catch { /* Best effort. */ }
  }
  return removed;
}

/** Delete one named backup file inside the library's own backups folder. */
export function deleteBackup(dataDir: string, name: string): boolean {
  if (!isBackupFilename(name)) throw new RefusedError('Invalid backup file name.');
  const folder = join(dataDir, FOLDER);
  if (!assertDirectory(folder)) return false;
  const path = join(folder, name);
  if (!existsSync(path)) return false;
  // A damaged library that was set aside can have its write-ahead log or journal beside it.
  for (const part of [...DB_AUX_SIDECARS, '']) rmSync(path + part, { force: true });
  return true;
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
  if (!assertDirectory(folder)) return [];
  return readdirSync(folder).flatMap((name): BackupFile[] => {
    const found = NAMES.exec(name);
    if (!found) return [];
    const [, prefix, year, month, day, hour, minute, second, millis] = found;
    const path = join(folder, name);
    let stat;
    try { stat = lstatSync(path); } catch { return []; }
    if (stat.isSymbolicLink() || !stat.isFile()) return [];
    return [{ kind: prefix === 'chats-' ? 'chats' : 'library', name, path, bytes: stat.size, createdAt: `${year}-${month}-${day}T${hour}:${minute}:${second}.${millis}Z`, ...(prefix === 'auto-' ? { automatic: true } : {}) }];
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Restores into a new folder only, so the current library and the backup both stay as they were. */
export function restoreBackup(file: string, to: string): RestoredLibrary {
  const restored = copyBackup(file, to);
  forgetPodcastChoices(join(restored.dataDir, LIBRARY_FILE));
  return restored;
}

function copyBackup(file: string, to: string): RestoredLibrary {
  const source = resolve(file);
  const target = resolve(to);
  assertNotSymlinkFile(source, 'That backup file does not exist.');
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
    // Only a library that a restore set aside can have changes waiting in a log beside it, and it isn't whole without them.
    if (basename(source).startsWith('fn-internet-before-restore-') && existsSync(`${source}-wal`)) {
      assertNotSymlinkFile(`${source}-wal`, 'The backup write-ahead log could not be read.');
      copyFileSync(`${source}-wal`, `${copy}-wal`, constants.COPYFILE_EXCL);
      chmodSync(`${copy}-wal`, 0o600);
    }
    const facts = sealLibraryFile(copy);
    keepEverything(copy);
    return { dataDir: target, ...facts };
  } catch (error) {
    rmSync(target, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

/**
 * Puts one of the library's own backups in its place. The backup is copied, checked, brought up to this version, and
 * opened before anything moves, so a copy that's damaged or from a newer version changes nothing. The library in use is
 * then set aside whole, as one more backup, and that's the way back. Keys and paired devices aren't part of a library,
 * so they stay. Nothing else may have it open, which the caller sees to and this checks.
 */
export function restoreLibrary(dataDir: string, name: string, now: Date): RestoredBackup {
  if (!isBackupFilename(name) || !name.endsWith('.sqlite')) throw new RefusedError('Choose one of the backups in the list.');
  const backupsDir = join(dataDir, FOLDER);
  // The library is set aside by renaming it, so there's never a moment without a whole one, and a rename can't cross drives.
  if (assertDirectory(backupsDir) && statSync(backupsDir).dev !== statSync(dataDir).dev) {
    throw new RefusedError("The backups folder is on another drive, so the library can't be set aside there. Move the folder back beside the library, then restore again.");
  }
  const source = join(backupsDir, name);
  assertNotSymlinkFile(source, 'That backup is no longer there.');

  const releaseRestoreLock = acquireRestoreLock(dataDir);
  const staging = join(dataDir, RESTORING);
  const library = join(dataDir, LIBRARY_FILE);
  const hadLibrary = existsSync(library);
  let releaseHold: (() => void) | undefined;
  try {
    // One that was ready and cut short goes first, so what it set aside isn't lost. Corrupt metadata beside an intact library is cleared.
    finishRestore(dataDir, { quarantineIfLibraryIntact: true });
    rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    const { counts } = copyBackup(source, staging);
    // Skip redundant pre-upgrade backup inside the disposable staging folder (the untouched backup already sits in backups/).
    new Store(staging, { skipUpgradeBackup: true }).close();

    let carried = false;
    // Acquire exclusive lock BEFORE reading live host state or checkpointing, and hold it through the swap on POSIX.
    if (existsSync(library)) {
      try {
        releaseHold = holdLibrary(dataDir, {
          checkpoint: true,
          onHeld: heldDb => { carried = carryHostState(heldDb, join(staging, LIBRARY_FILE)); },
        });
      } catch (error) {
        if (libraryFault(error) !== 'damaged') throw error;
        lockXBudget(join(staging, LIBRARY_FILE));
      }
    }
    if (!carried) forgetPodcastChoices(join(staging, LIBRARY_FILE));

    // Seal staged DB back to DELETE journal mode and fsync so no uncheckpointed WAL frames can be lost on rename.
    const stagedDb = join(staging, LIBRARY_FILE);
    sealLibraryFile(stagedDb);
    for (const part of DB_AUX_SIDECARS) {
      if (existsSync(stagedDb + part)) rmSync(stagedDb + part, { force: true });
    }
    // Opened for writing, because Windows refuses to flush a handle that can only read.
    const fd = openSync(stagedDb, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }

    let chosen = now;
    const collision = (candidate: string) => DB_SIDECARS.some(part => existsSync(join(backupsDir, candidate + part)));
    while (collision(`fn-internet-before-restore-${stamp(chosen)}.sqlite`)) chosen = new Date(chosen.getTime() + 1);
    const setAside = `fn-internet-before-restore-${stamp(chosen)}.sqlite`;
    const replaced = existsSync(library);
    const ready = openSync(join(staging, `${RESTORE_READY}.partial`), 'wx', 0o600);
    try { writeFileSync(ready, JSON.stringify({ setAside })); fsyncSync(ready); } finally { closeSync(ready); }
    renameSync(join(staging, `${RESTORE_READY}.partial`), join(staging, RESTORE_READY));

    // On Windows an open handle blocks renameSync; .restore.lock keeps every other Store opener out across the rename.
    if (process.platform === 'win32') {
      releaseHold?.();
      releaseHold = undefined;
    }
    finishRestore(dataDir);
    return { restored: name, setAside: replaced ? setAside : null, counts };
  } catch (error) {
    const armed = existsSync(join(staging, RESTORE_READY));
    const movedAside = hadLibrary && !existsSync(library);
    if (!movedAside) {
      rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
    if (armed) {
      throw new RefusedError('The restore paused partway through moving the library and will finish the next time the app starts.');
    }
    throw error;
  } finally {
    try { releaseHold?.(); } catch { /* Best effort. */ }
    releaseRestoreLock();
  }
}
