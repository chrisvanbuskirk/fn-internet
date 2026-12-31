import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { libraryFault } from './failures.js';
import { LibraryInUse } from './store.js';

/** Held for as long as a server runs. It's an empty SQLite file, only for its lock, and it's never removed, so everyone locks the same one. */
export const SERVER_LOCK_FILE = '.server.lock';
/** Who holds the lock, for the message someone else gets. It's only a note: whether a server is running is what the lock says. */
export const SERVER_NOTE_FILE = '.server.json';
/** Longer than a server gets to finish closing, so opening the app again right after it was force quit waits for the old one. */
export const SERVER_LOCK_WAIT_MS = 10_000;
const LOOK_AGAIN_MS = 100;

export interface ServerNote { port: number; version?: string | undefined }

// Node closes a database nothing refers to any more, and that would let go of the lock while the server still runs.
const held = new Set<DatabaseSync>();

/** Taken at once or not at all. `busy` means another process, or this one, already has it. */
function tryLock(path: string): DatabaseSync | { busy: unknown } {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    // Left open on purpose. The system drops it when this process ends, however it ends, so a crash never leaves one behind.
    db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE;');
    return db;
  } catch (error) {
    try { db?.close(); } catch { /* It never opened. */ }
    if (libraryFault(error) === 'busy') return { busy: error };
    throw error;
  }
}

function readNote(dataDir: string): ServerNote | null {
  try {
    const note = JSON.parse(readFileSync(join(dataDir, SERVER_NOTE_FILE), 'utf8')) as { port?: unknown; version?: unknown } | null;
    if (!Number.isInteger(note?.port) || Number(note?.port) < 1 || Number(note?.port) > 65_535) return null;
    const version = typeof note?.version === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(note.version) ? note.version : undefined;
    return { port: Number(note?.port), version };
  } catch { return null; }
}

function writeNote(dataDir: string, note: ServerNote): void {
  const path = join(dataDir, SERVER_NOTE_FILE);
  try {
    writeFileSync(`${path}.partial`, JSON.stringify(note), { mode: 0o600 });
    renameSync(`${path}.partial`, path);
  } catch {
    // Without a note the message only says less, but one from an earlier server would name the wrong port.
    try { rmSync(path, { force: true }); } catch { /* Best effort. */ }
  }
}

function inUse(dataDir: string, cause: unknown): LibraryInUse {
  const note = readNote(dataDir);
  const who = note?.version ? `fn internet ${note.version}` : 'Another fn internet server';
  return new LibraryInUse(`${who} is already running with this library${note ? `, on port ${note.port}` : ''}. Quit it, then try again.`, { cause });
}

/**
 * Lets one server at a time run on a library, whatever port each one asks for. Two would each replace the other's agent
 * token, run the same schedule, and could upgrade the library under each other. It's taken before the library is opened,
 * for that last reason. The CLI and MCP clients don't take it, because they're meant to work beside a server.
 */
export async function holdServer(dataDir: string, note: ServerNote, waitMs = SERVER_LOCK_WAIT_MS): Promise<() => void> {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, SERVER_LOCK_FILE);
  // Only when it's missing: on macOS and Linux, closing any handle to a locked file drops this process's lock on it.
  if (!existsSync(path)) closeSync(openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, 0o600));
  const until = Date.now() + waitMs;
  let lock = tryLock(path);
  while ('busy' in lock) {
    if (Date.now() >= until) throw inUse(dataDir, lock.busy);
    await sleep(LOOK_AGAIN_MS);
    lock = tryLock(path);
  }
  const db = lock;
  held.add(db);
  writeNote(dataDir, note);
  return () => {
    if (!held.delete(db)) return;
    try { rmSync(join(dataDir, SERVER_NOTE_FILE), { force: true }); } catch { /* The next server writes its own. */ }
    db.close();
  };
}
