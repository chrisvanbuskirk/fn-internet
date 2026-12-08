import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { IncomingItem } from '../core/types.js';

/**
 * Feeds are parsed in a process of their own, and only there. A parser on the main thread can't be interrupted by any
 * signal, so one hostile feed could stop the server for hours or run it out of memory. A worker thread alone isn't
 * enough: on Node 24, running out of memory in a worker sometimes aborts the whole process. Inside its own process that
 * ends one read, killing it stops the parser whatever it's doing, and all of its memory goes back when it exits.
 * This doesn't depend on recognizing what makes a feed hostile, so it also covers what nobody has thought of yet.
 */

export interface FeedReadJob {
  body: string;
  /** Where the body came from, for relative links. */
  url: string;
  /** Whether an audio enclosure can stand in for an item's link. */
  audioLinks: boolean;
}
export interface FeedRead {
  /** What the feed calls itself, in plain text. */
  name: string;
  items: IncomingItem[];
  examined?: number;
  /** The feed has podcast metadata or audio enclosures. */
  podcastFeed?: true;
  podcastDiscovery?: import('../core/types.js').ShowCredits;
  imageUrl?: string;
}
export type FeedReadReply = { read: FeedRead } | { refused: string };

/**
 * Whose read this is. Each kind runs one at a time, so someone adding feeds can't hold up a refresh. That makes at most
 * two at once in a process, and another process using the same library, such as the CLI, has its own two.
 */
export type FeedReadKind = 'refresh' | 'check';

// Set when the server is packaged, where there's no file to load. See scripts/build-sidecar.mjs.
declare const __FEED_WORKER_SOURCE__: string | undefined;

/** A real feed at the 32 MiB limit reads in about a second. */
const DEADLINE_MS = 10_000;
/** The largest real feed found, at 27.2 MiB, needs between 384 and 448 MiB, and nearly every other needs far less. Without a limit, 32 MiB of opening tags needs about 4 GiB. */
const HEAP_LIMIT_MB = 640;
/** Each one waiting holds a whole feed in memory, so the line can't grow without end. */
const MOST_WAITING = 4;
/** Only for a parent that can no longer stop it. A parent that has gone is noticed at once. */
const CHILD_GIVES_UP_MS = 60_000;
/** The self check has to reach the memory limit, and on a busy computer that can take longer than a read is allowed. */
const MEMORY_CHECK_DEADLINE_MS = 45_000;

const TOO_LONG = 'That feed took too long to read.';
const TOO_MUCH = 'That feed needs too much memory to read.';
const CANNOT = 'The app could not read that feed.';

interface Waiter { go(): void; stop(reason: unknown): void }
interface Line { busy: boolean; waiting: Waiter[] }
const lines: Record<FeedReadKind, Line> = { refresh: { busy: false, waiting: [] }, check: { busy: false, waiting: [] } };
const running = new Set<(reason: unknown) => void>();

async function takeTurn(line: Line, signal: AbortSignal | undefined): Promise<void> {
  if (!line.busy) { line.busy = true; return; }
  if (line.waiting.length >= MOST_WAITING) throw new Error('The app is reading too many feeds right now. Try again in a moment.');
  await new Promise<void>((resolve, reject) => {
    const leave = () => waiter.stop(signal?.reason);
    const waiter: Waiter = {
      go() { signal?.removeEventListener('abort', leave); resolve(); },
      stop(reason) {
        signal?.removeEventListener('abort', leave);
        line.waiting.splice(line.waiting.indexOf(waiter), 1);
        reject(reason);
      },
    };
    line.waiting.push(waiter);
    signal?.addEventListener('abort', leave, { once: true });
  });
}

function endTurn(line: Line): void {
  const next = line.waiting.shift();
  if (next) next.go(); else line.busy = false;
}

/** Only what a program can't start without. In particular not NODE_OPTIONS, which could change what the child runs. */
function childEnvironment(): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of ['SystemRoot', 'LD_LIBRARY_PATH']) {
    const value = process.env[name];
    if (value) kept[name] = value;
  }
  return kept;
}

function inChild(job: FeedReadJob, signal: AbortSignal | undefined, deadlineMs: number): Promise<FeedRead> {
  return new Promise((resolve, reject) => {
    const packaged = typeof __FEED_WORKER_SOURCE__ === 'string';
    const child = spawn(process.execPath, packaged ? ['--read-feed'] : [fileURLToPath(new URL('./feed-child.js', import.meta.url))], {
      // It reports only through the channel. An MCP server's stdout is protocol traffic, so nothing here may reach it.
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: childEnvironment(), windowsHide: true,
    });
    let reply: FeedReadReply | undefined;
    let stopped: { reason: unknown } | undefined;
    let finished = false;
    const stop = (reason: unknown) => { stopped ??= { reason }; child.kill('SIGKILL'); };
    const aborted = () => stop(signal?.reason);
    const timer = setTimeout(() => stop(new Error(TOO_LONG)), deadlineMs);
    const finish = (settle: () => void) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      running.delete(stop);
      signal?.removeEventListener('abort', aborted);
      settle();
    };
    running.add(stop);
    signal?.addEventListener('abort', aborted, { once: true });
    child.once('message', message => { reply = message as FeedReadReply; child.kill('SIGKILL'); });
    child.on('error', () => finish(() => reject(new Error(CANNOT))));
    // After the process has gone and the channel has been read to its end, so the memory is free and the reply is here.
    child.once('close', (code, exitSignal) => finish(() => {
      if (stopped) reject(stopped.reason);
      else if (!reply) reject(new Error(exitSignal === 'SIGABRT' || code === 134 ? TOO_MUCH : CANNOT));
      else if ('read' in reply) resolve(reply.read);
      else reject(new Error(reply.refused));
    }));
    // A child that has already gone is reported by `close`.
    child.send(job, () => {});
  });
}

/** Reads a feed's body into plain, bounded items. Refuses by throwing, with a message that's safe to show and store. */
export async function readFeed(job: FeedReadJob, limits: { signal?: AbortSignal | undefined; deadlineMs?: number | undefined; kind?: FeedReadKind | undefined } = {}): Promise<FeedRead> {
  limits.signal?.throwIfAborted();
  const line = lines[limits.kind ?? 'refresh'];
  await takeTurn(line, limits.signal);
  try { return await inChild(job, limits.signal, limits.deadlineMs ?? DEADLINE_MS); }
  finally { endTurn(line); }
}

/** Ends every read in this process, for shutting down. Nothing waits for one after this. */
export function stopFeedReads(): void {
  const reason = new Error('The app is closing.');
  for (const line of Object.values(lines)) for (const waiter of [...line.waiting]) waiter.stop(reason);
  for (const stop of [...running]) stop(reason);
}

/**
 * The child's side. A worker thread is what sets the memory limit, because a packaged server can't be given flags, and
 * it leaves this thread free to notice that the parent has gone. If the worker takes the process down, that's the limit.
 */
export function serveFeedRead(): void {
  let replied = false;
  const answer = (reply: FeedReadReply) => {
    if (replied) return;
    replied = true;
    process.send?.(reply, () => process.exit(0));
  };
  process.once('disconnect', () => process.exit(0));
  setTimeout(() => process.exit(1), CHILD_GIVES_UP_MS).unref();
  process.once('message', job => {
    const embedded = typeof __FEED_WORKER_SOURCE__ === 'string' ? __FEED_WORKER_SOURCE__ : undefined;
    const worker = new Worker(embedded ?? new URL('./feed-worker.js', import.meta.url), {
      ...(embedded ? { eval: true } : {}),
      workerData: job,
      resourceLimits: { maxOldGenerationSizeMb: HEAP_LIMIT_MB },
      env: {}, execArgv: [], stdout: true, stderr: true,
    });
    worker.once('message', answer);
    worker.once('error', (error: NodeJS.ErrnoException) => answer({ refused: error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? TOO_MUCH : CANNOT }));
    worker.once('exit', () => answer({ refused: CANNOT }));
  });
}

/** Whether this build can read a feed, and can stop one that's made to hang it or use up its memory. Reads no library and no network. */
export async function checkFeedReader(): Promise<{ ok: boolean; detail?: string }> {
  const url = 'https://podcasts.testsite.org/feed.xml';
  const start = '<rss version="2.0"><channel><title>A check</title>';
  const refusal = (body: string, deadlineMs?: number) => readFeed({ body, url, audioLinks: true }, { deadlineMs }).then(() => 'read', (error: Error) => error.message);
  try {
    const read = await readFeed({ body: `${start}<item><title>One</title><link>https://podcasts.testsite.org/1</link></item></channel></rss>`, url, audioLinks: true });
    if (read.name !== 'A check' || read.items.length !== 1) return { ok: false, detail: 'It did not read a small feed correctly.' };
    const hang = await refusal(`${start}<!${'a'.repeat(64 * 1024)}`, 500);
    if (hang !== TOO_LONG) return { ok: false, detail: `A feed made to hang it gave: ${hang}` };
    const memory = await refusal(`${start}${'<a>'.repeat(Math.floor(8 * 1024 * 1024 / 3))}`, MEMORY_CHECK_DEADLINE_MS);
    if (memory !== TOO_MUCH) return { ok: false, detail: `A feed made to use up its memory gave: ${memory}` };
    return { ok: true };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : 'It failed.' };
  }
}
