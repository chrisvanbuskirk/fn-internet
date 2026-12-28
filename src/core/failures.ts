import { homedir } from 'node:os';

/** What went wrong with the library itself, or the disk it's on, rather than with what was asked. */
export type LibraryFault = 'damaged' | 'full' | 'busy' | 'no-access';

/** A refusal whose sentence is written for the person who asked, so an adapter can pass it on as it is. */
export class RefusedError extends Error {}

/** Nothing that was reachable before can be reached now, so a refresh didn't start, and everything is still due. */
export class OfflineError extends RefusedError {
  constructor() { super('This computer looks offline, so nothing was refreshed. Try again once it\'s connected.'); }
}

// SQLite's own result codes. The extended ones keep the plain code in their low byte.
const SQLITE_FAULTS: Readonly<Record<number, LibraryFault>> = { 5: 'busy', 6: 'busy', 8: 'no-access', 10: 'no-access', 11: 'damaged', 13: 'full', 14: 'no-access', 23: 'no-access', 26: 'damaged' };
const SYSTEM_FAULTS: Readonly<Record<string, LibraryFault>> = { ENOSPC: 'full', EDQUOT: 'full', EROFS: 'no-access', EIO: 'no-access' };

const errorCode = (error: unknown): string | null => error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : null;

/** Names a full disk, a damaged file, a busy library, or one that can't be written to, or null for anything else. */
export function libraryFault(error: unknown): LibraryFault | null {
  if (!(error instanceof Error)) return null;
  const fault = 'errcode' in error && typeof error.errcode === 'number' ? SQLITE_FAULTS[error.errcode & 0xff] : SYSTEM_FAULTS[errorCode(error) ?? ''];
  return fault ?? (error.cause === undefined ? null : libraryFault(error.cause));
}

/** What a person is told when something they asked for met one of these. Each says what to do next. */
export const FAULT_WORDS: Readonly<Record<LibraryFault, string>> = {
  damaged: "This library's file is damaged, so this couldn't be done. Restore a backup in Settings, under Refresh & Storage.",
  full: 'The disk this library is on is full. Make some room, then try again.',
  busy: 'Something else is using this library right now. Wait a moment, then try again.',
  'no-access': "The library's folder couldn't be read or written. Check that its disk is connected and that your account can change it, then try again.",
};

const START_WORDS: Readonly<Record<LibraryFault, string>> = {
  damaged: "This library's file is damaged, so it can't be opened. Restore a backup to carry on from there.",
  full: 'The disk this library is on is full, so it can\'t be opened. Make some room, then try again.',
  busy: 'Something else is using this library: another copy of the app, a command, a scheduled job, or an MCP client. Quit it, then try again.',
  'no-access': FAULT_WORDS['no-access'],
};

export interface StartFailure {
  code: 'startup_failed' | 'library_damaged' | 'disk_full' | 'library_in_use' | 'library_no_access';
  /** For the window and the terminal. Null when nothing useful is known beyond what the log holds. */
  message: string | null;
}

const START_CODES: Readonly<Record<LibraryFault, StartFailure['code']>> = { damaged: 'library_damaged', full: 'disk_full', busy: 'library_in_use', 'no-access': 'library_no_access' };

/**
 * Why the server couldn't start, for the person in front of it. The app wrote its own errors to be read, so those pass
 * whole. Anything else came from Node, SQLite, or a mistake in the code, so it's named when it's known, and left to the
 * log when it isn't.
 */
export function startFailure(error: unknown): StartFailure {
  const written = appWrote(error);
  const fault = libraryFault(error) ?? (['EACCES', 'EPERM'].includes(errorCode(error) ?? '') ? 'no-access' : null);
  if (fault) return { code: START_CODES[fault], message: written ? oneLine((error as Error).message) : START_WORDS[fault] };
  return { code: 'startup_failed', message: written ? oneLine((error as Error).message) : null };
}

/** Node and SQLite put a code on what they throw, and a mistake in the code has a class of its own. */
function appWrote(error: unknown): boolean {
  return error instanceof Error && error.message.trim() !== '' && !('errcode' in error)
    && !/^(?:E[A-Z0-9]+|ERR_[A-Z0-9_]+)$/.test(errorCode(error) ?? '')
    && !(error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError || error instanceof AggregateError || error.name === 'ZodError');
}

/** What the app wrote about a failure, or a plain sentence for a library that can't be used, or null when there's neither. */
export function knownReason(error: unknown): string | null {
  if (appWrote(error)) return oneLine((error as Error).message);
  const fault = libraryFault(error);
  return fault && FAULT_WORDS[fault];
}

/** The same for a terminal or a program, which would rather have a raw message than none. */
export function plainReason(error: unknown, otherwise: string): string {
  return libraryFault(error) ? knownReason(error)! : error instanceof Error ? error.message : otherwise;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The first line of a stack that says where, as a function and a file's own name, without the folders it's in. */
function whereabouts(stack: string | undefined): string {
  for (const line of stack?.split('\n') ?? []) {
    const found = /^\s+at (?:(.+) \()?(?:.*[\\/])?([^\\/()]+:\d+):\d+\)?$/.exec(line);
    if (found) return ` at ${found[1] ? `${found[1]} ` : ''}(${found[2]})`;
  }
  return '';
}

/**
 * One line about a failure nobody planned for, for the log a person can open or send. It says what kind of error it was
 * and where in the app. Saved keys are taken out by `redact`, an address keeps only its host, and the home folder's name
 * goes.
 */
export function failureLine(what: string, error: unknown, redact: (text: string) => string = text => text): string {
  if (!(error instanceof Error)) return `${what}: something that isn't an error was thrown`;
  const code = 'errcode' in error && typeof error.errcode === 'number' ? `SQLite ${error.errcode}` : errorCode(error);
  const home = homedir();
  let text = redact(error.message);
  if (home.length > 1) text = text.split(home).join('~');
  text = oneLine(text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/?#'"@]*@)?([^\s/?#'"]+)[^\s'"]*/gi, '$1$2')).slice(0, 300);
  const kind = error.name === 'Error' ? error.constructor.name : error.name;
  return `${what}: ${kind}${code ? ` ${code}` : ''}: ${text || 'no message'}${whereabouts(error.stack)}`;
}

/** The parts of an address that are the API's own words, with anything that names a thing in the library left out. */
export function routeShape(path: string): string {
  const parts = path.split('/').slice(0, 12).map(part => /^[a-z][a-z-]{0,31}$/.test(part) || part === '' || part === 'v1' ? part : ':id');
  return parts.join('/') || '/';
}

const REPEAT_MS = 60_000;

/** Writes each failure once a minute at most, with how many like it came between, so one that repeats can't bury the rest. */
export function failureLog(write: (line: string) => void, now: () => number = Date.now): (line: string) => void {
  const seen = new Map<string, { at: number; more: number }>();
  return line => {
    const at = now();
    const last = seen.get(line);
    if (last && at - last.at < REPEAT_MS && at >= last.at) { last.more += 1; return; }
    seen.delete(line);
    if (seen.size >= 200) seen.delete(seen.keys().next().value!);
    seen.set(line, { at, more: 0 });
    try { write(`${new Date(at).toISOString()} ${line}${last?.more ? ` (${last.more} more like this since the last line)` : ''}\n`); } catch { /* A full disk can't stop the answer. */ }
  };
}
