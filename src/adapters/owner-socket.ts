import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';

/**
 * What the shell hears over its pipe from a server it started, for one it didn't: the same events, one JSON line each,
 * on a socket only this account can open. The first line says who this is, before anything private, and what still holds
 * is said again to whoever comes later. The agent token goes to this account's own app here and through no address.
 */
export interface OwnerSocketOptions {
  path: string;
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

/** Whether something answers there. A server that ended without tidying up leaves a file nobody answers at. */
const answers = (path: string) => new Promise<boolean>(done => {
  const probe = connect(path);
  probe.once('connect', () => { probe.destroy(); done(true); });
  probe.once('error', () => done(false));
});

export async function openOwnerSocket({ path, hello, onStop }: OwnerSocketOptions): Promise<OwnerSocket> {
  // The default access to a named pipe lets other accounts read it, so Windows needs a way of its own first.
  if (process.platform === 'win32') throw new Error('Windows has no owner-only socket here yet.');
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  let there;
  try { there = lstatSync(path); } catch { /* Nothing is there. */ }
  if (there) {
    if (!there.isSocket()) throw new Error('Something else is where the app\'s socket goes.');
    if (await answers(path)) throw new Error('Another server already has the app\'s socket.');
    rmSync(path, { force: true });
  }
  const standing = new Map<string, string>();
  const listeners = new Set<Socket>();
  const line = (event: AppEvent) => `${JSON.stringify(event)}\n`;
  const server: Server = createServer(socket => {
    listeners.add(socket);
    socket.once('close', () => listeners.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    let request = '';
    socket.on('data', chunk => {
      request += String(chunk);
      const lines = request.split('\n');
      request = lines.pop()!;
      if (request.length > MAX_REQUEST) { socket.destroy(); return; }
      for (const text of lines) {
        let asked: unknown;
        try { asked = JSON.parse(text); } catch { continue; }
        if (asked !== null && typeof asked === 'object' && 'do' in asked && asked.do === 'stop') onStop();
      }
    });
    socket.write(line({ event: 'hello', ...hello }) + [...standing.values()].join(''));
  });
  await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(path, () => { server.off('error', reject); done(); }); });
  server.on('error', () => { /* One connection that couldn't be taken. The next one can be. */ });
  chmodSync(path, 0o600);
  return {
    say(event) {
      const text = line(event);
      if (STANDING.has(event.event)) standing.set(event.event, text);
      for (const socket of listeners) { if (socket.writableLength > MAX_WAITING) socket.destroy(); else socket.write(text); }
    },
    heard: () => listeners.size > 0,
    close() {
      server.close();
      for (const socket of listeners) socket.destroy();
      try { rmSync(path, { force: true }); } catch { /* The next server clears it. */ }
    },
  };
}
