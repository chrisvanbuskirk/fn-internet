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
const SQLITE_FAULTS: Readonly<Record<number, LibraryFault>> = { 3: 'no-access', 5: 'busy', 6: 'busy', 8: 'no-access', 10: 'no-access', 11: 'damaged', 13: 'full', 14: 'no-access', 15: 'busy', 23: 'no-access', 26: 'damaged' };
const SYSTEM_FAULTS: Readonly<Record<string, LibraryFault>> = { ENOSPC: 'full', EDQUOT: 'full', EROFS: 'no-access', EIO: 'no-access', ENXIO: 'no-access', ENODEV: 'no-access', ESTALE: 'no-access' };
const ACCESS_CODES: ReadonlySet<string> = new Set(['EACCES', 'EPERM']);

const errorCode = (error: unknown): string | null => error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : null;

function hasSystemCode(error: unknown, codes: ReadonlySet<string>, seen = new Set<unknown>()): boolean {
  if (!(error instanceof Error) || seen.has(error) || seen.size >= 8) return false;
  seen.add(error);
  const code = errorCode(error);
  if (code !== null && codes.has(code)) return true;
  return error.cause !== undefined && hasSystemCode(error.cause, codes, seen);
}

/** Names a full disk, a damaged file, a busy library, or one that can't be written to, or null for anything else. */
export function libraryFault(error: unknown, seen = new Set<unknown>()): LibraryFault | null {
  if (!(error instanceof Error) || seen.has(error) || seen.size >= 8) return null;
  seen.add(error);
  const fault = 'errcode' in error && typeof error.errcode === 'number' ? SQLITE_FAULTS[error.errcode & 0xff] : SYSTEM_FAULTS[errorCode(error) ?? ''];
  return fault ?? (error.cause === undefined ? null : libraryFault(error.cause, seen));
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
  const fault = libraryFault(error) ?? (hasSystemCode(error, ACCESS_CODES) ? 'no-access' : null);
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
  const fault = libraryFault(error) ?? (hasSystemCode(error, ACCESS_CODES) ? 'no-access' : null);
  return fault && FAULT_WORDS[fault];
}

/** The same for a terminal or a program, which would rather have a raw message than none. */
export function plainReason(error: unknown, otherwise: string): string {
  const fault = libraryFault(error) ?? (hasSystemCode(error, ACCESS_CODES) ? 'no-access' : null);
  return fault ? knownReason(error)! : error instanceof Error ? error.message : otherwise;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Strips credentials, paths, and queries from URL-like spans, even with `@` or `?` inside passwords or quotes. */
function scrubUrls(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s"'<>`]+)/gi, (_match, scheme: string, rest: string) => {
    const clean = rest.replace(/[),.;:!?]+$/, '');
    const suffix = rest.slice(clean.length);
    try {
      const parsed = new URL(`${scheme}${clean}`);
      if (parsed.host) return `${parsed.protocol}//${parsed.host}${suffix}`;
    } catch { /* Fall back to manual userinfo/path stripping for malformed credential URLs. */ }
    const slash = clean.indexOf('/');
    const authority = slash >= 0 ? clean.slice(0, slash) : clean;
    const at = authority.lastIndexOf('@');
    const hostPart = at >= 0 ? authority.slice(at + 1) : authority.split(/[?#]/)[0]!;
    const host = hostPart.replace(/[^\w.:\-[\]]+.*$/, '');
    return `${scheme}${host || '[redacted]'}${suffix}`;
  });
}

function scrubGenericSecrets(text: string): string {
  return scrubUrls(text)
    .replace(/\b(Bearer|Basic)\s+[^\s'",;)}\]]+/gi, '$1 [redacted]')
    .replace(/\bfn[adr]_[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|password|passwd|secret)=([^\s&'",;)}\]]+)/gi, '$1=[redacted]');
}

function sanitizeText(text: string, redact: (value: string) => string, maxChars: number): string {
  const home = homedir();
  let safe = redact(text);
  if (home.length > 1) safe = safe.split(home).join('~');
  safe = redact(scrubGenericSecrets(safe));
  return oneLine(safe).slice(0, maxChars);
}

/** The first stack frame after `error.message` lines, by function and file basename only. */
function whereabouts(error: Error): string {
  if (typeof error.stack !== 'string') return '';
  const skip = Math.max(1, error.message.split('\n').length);
  for (const line of error.stack.split('\n').slice(skip)) {
    const found = /^\s+at (?:([A-Za-z0-9_.$<>[\] ]{1,80}) \()?(?:.*[\\/])?([A-Za-z0-9._-]{1,80}:\d+):\d+\)?$/.exec(line);
    if (found) return ` at ${found[1] ? `${found[1].trim()} ` : ''}(${found[2]})`;
  }
  return '';
}

function causeTrail(error: Error, redact: (text: string) => string): string {
  const parts: string[] = [];
  const seen = new Set<unknown>([error]);
  let current: unknown = error.cause;
  while (current instanceof Error && !seen.has(current) && parts.length < 2) {
    seen.add(current);
    const code = 'errcode' in current && typeof current.errcode === 'number' ? `SQLite ${current.errcode}` : errorCode(current);
    const kind = current.name === 'Error' ? current.constructor.name : current.name;
    const text = sanitizeText(current.message, redact, 120);
    parts.push(`${kind}${code ? ` ${code}` : ''}${text ? `: ${text}` : ''}`);
    current = current.cause;
  }
  return parts.length ? ` (caused by ${parts.join(' -> ')})` : '';
}

/**
 * One line about a failure nobody planned for, for the log a person can open or send. It says what kind of error it was
 * and where in the app. Saved keys are taken out by `redact`, an address keeps only its host, and the home folder's name
 * goes.
 */
export function failureLine(what: string, error: unknown, redact: (text: string) => string = text => text): string {
  if (!(error instanceof Error)) return `${what}: something that isn't an error was thrown`;
  const code = 'errcode' in error && typeof error.errcode === 'number' ? `SQLite ${error.errcode}` : errorCode(error);
  const text = sanitizeText(error.message, redact, 300);
  const kind = error.name === 'Error' ? error.constructor.name : error.name;
  const where = whereabouts(error);
  const line = `${what}: ${kind}${code ? ` ${code}` : ''}: ${text || 'no message'}${causeTrail(error, redact)}${where}`;
  return oneLine(redact(scrubGenericSecrets(line)));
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
