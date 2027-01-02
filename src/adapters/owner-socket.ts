import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';

/**
 * What the shell hears over its pipe from a server it started, for one it didn't: the same events, one JSON line each,
 * on a socket only this account can open. The first line says who this is, before anything private, and what still holds
 * is said again to whoever comes later. The agent token goes to this account's own app here and nowhere else.
 */
export interface OwnerSocketOptions {
  path: string;
  /** A door instead of a socket, as on Windows. See `Door`. */
  door?: boolean | undefined;
  hello: { version?: string | undefined; dataDir: string; defaultLibrary: boolean };
  /** The app asks before it updates itself, restores a backup, or changes how the server runs. */
  onStop: () => void;
}

export type AppEvent = { event: string } & Record<string, unknown>;

/** Events that stay true until the next one of their kind. Anything else is news, and is said once. */
const STANDING: ReadonlySet<string> = new Set(['listening', 'pending-sign-in', 'error']);
const MAX_REQUEST = 1024;
/** Far more than every event of a day. Someone who stopped reading is let go before this holds more for them. */
const MAX_WAITING = 256 * 1024;

export interface OwnerSocket {
  say(event: AppEvent): void;
  /** Whether anyone would hear it. */
  heard(): boolean;
  close(): void;
}

/**
 * Windows lets other accounts read a pipe that Node makes, and Node makes no socket files there. So the file that only this
 * account can read isn't the socket but says where it is: a port of this computer's own, and two words made for this run.
 * Whoever comes has to say `ask` first, and hears nothing otherwise. They hear `answer` first, so that whatever else has the
 * port once this server is gone can't pass for it. `src-tauri/src/background.rs` is the one that comes.
 */
interface Door { port: number; ask: string; answer: string }

/** How long someone at the door may take to say the word. */
const PATIENCE_MS = 2_000;
const same = (said: string, word: string) => { const [a, b] = [Buffer.from(said), Buffer.from(word)]; return a.length === b.length && timingSafeEqual(a, b); };

function readDoor(path: string): Door | undefined {
  try {
    const door = JSON.parse(readFileSync(path, 'utf8')) as Partial<Door> | null;
    const word = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
    return door && Number.isInteger(door.port) && door.port! > 0 && door.port! < 65_536 && word(door.ask) && word(door.answer) ? door as Door : undefined;
  } catch { return undefined; }
}

/** Whether a server answers there. One that ended without tidying up leaves a file, and nobody or anybody at its port. */
const answers = (path: string, door: Door | undefined) => new Promise<boolean>(done => {
  const probe = door ? connect(door.port, '127.0.0.1') : connect(path);
  const end = (answer: boolean) => { probe.destroy(); done(answer); };
  let heard = '';
  probe.setTimeout(PATIENCE_MS, () => end(false));
  probe.once('connect', () => { if (door) probe.write(`${door.ask}\n`); else end(true); });
  probe.on('data', chunk => { heard += chunk.toString('latin1'); if (heard.length > door!.answer.length) end(same(heard.slice(0, door!.answer.length + 1), `${door!.answer}\n`)); });
  probe.once('close', () => end(false));
  probe.once('error', () => end(false));
});

export async function openOwnerSocket({ path, door = process.platform === 'win32', hello, onStop }: OwnerSocketOptions): Promise<OwnerSocket> {
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // On Windows the folder is the app's own in this account's profile, which Windows itself keeps other people out of.
  if (process.platform !== 'win32') chmodSync(folder, 0o700);
  let there;
  try { there = lstatSync(path); } catch { /* Nothing is there. */ }
  if (there) {
    if (door ? !there.isFile() : !there.isSocket()) throw new Error('Something else is where the app\'s socket goes.');
    const last = door ? readDoor(path) : undefined;
    if ((!door || last) && await answers(path, last)) throw new Error('Another server already has the app\'s socket.');
    rmSync(path, { force: true });
  }
  const words = door ? { ask: randomBytes(32).toString('hex'), answer: randomBytes(32).toString('hex') } : undefined;
  const standing = new Map<string, string>();
  const listeners = new Set<Socket>();
  const line = (event: AppEvent) => `${JSON.stringify(event)}\n`;
  const join = (socket: Socket, already = '') => {
    listeners.add(socket);
    let request = '';
    const hear = (chunk: unknown) => {
      request += String(chunk);
      const lines = request.split('\n');
      request = lines.pop()!;
      if (request.length > MAX_REQUEST) { socket.destroy(); return; }
      for (const text of lines) {
        let asked: unknown;
        try { asked = JSON.parse(text); } catch { continue; }
        if (asked !== null && typeof asked === 'object' && 'do' in asked && asked.do === 'stop') onStop();
      }
    };
    socket.on('data', hear);
    socket.write(line({ event: 'hello', ...hello }) + [...standing.values()].join(''));
    if (already) hear(already);
  };
  const atDoor = (socket: Socket, { ask, answer }: Pick<Door, 'ask' | 'answer'>) => {
    const waited = setTimeout(() => socket.destroy(), PATIENCE_MS);
    socket.once('close', () => clearTimeout(waited));
    let said = '';
    const hear = (chunk: unknown) => {
      said += String(chunk);
      const end = said.indexOf('\n');
      if (end < 0 && said.length <= ask.length) return;
      if (end < 0 || !same(said.slice(0, end), ask)) { socket.destroy(); return; }
      clearTimeout(waited);
      socket.off('data', hear);
      socket.write(`${answer}\n`);
      join(socket, said.slice(end + 1));
    };
    socket.on('data', hear);
  };
  const open = new Set<Socket>();
  const server: Server = createServer(socket => {
    open.add(socket);
    socket.once('close', () => { open.delete(socket); listeners.delete(socket); });
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    if (words) atDoor(socket, words); else join(socket);
  });
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    const ready = () => { server.off('error', reject); done(); };
    if (words) server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, ready); else server.listen(path, ready);
  });
  server.on('error', () => { /* One connection that couldn't be taken. The next one can be. */ });
  if (words) {
    // Whole from the moment it's there: the app may be looking.
    const partial = `${path}.partial`;
    try {
      rmSync(partial, { force: true });
      writeFileSync(partial, JSON.stringify({ port: (server.address() as AddressInfo).port, ...words } satisfies Door), { mode: 0o600, flag: 'wx' });
      renameSync(partial, path);
    } catch (error) { server.close(); throw error; }
  } else chmodSync(path, 0o600);
  return {
    say(event) {
      const text = line(event);
      if (STANDING.has(event.event)) standing.set(event.event, text);
      for (const socket of listeners) { if (socket.writableLength > MAX_WAITING) socket.destroy(); else socket.write(text); }
    },
    heard: () => listeners.size > 0,
    close() {
      server.close();
      for (const socket of open) socket.destroy();
      try { rmSync(path, { force: true }); } catch { /* The next server clears it. */ }
    },
  };
}
