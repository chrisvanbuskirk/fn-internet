import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { existsSync } from 'node:fs';
import { isIP, isIPv4 } from 'node:net';
import { join } from 'node:path';

/** Checks an address phones are given for this server: this tailnet's own, over HTTPS, and nothing after it. */
export function tailscaleOrigin(value: string | undefined): URL | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid Tailscale origin.'); }
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Tailscale origin must be an HTTPS ts.net origin without a path.');
  }
  return url;
}

// A phone can't list the other devices on its tailnet, so it can't look for this server. This server's computer can list
// them, so it tells each of the owner's own phones and Macs its address, and nothing else. The shell does the same for a
// server it started (`src-tauri/src/discovery.rs`). `test/fixtures/tailnet-announcements.json` keeps the two the same.
const PHONE_PORT = 4318;
const BATCH = 32;
const EVERY_MS = 30_000;
const READ_MS = 6_000;
/** A large tailnet's status is long. */
const MAX_STATUS_BYTES = 32 * 1024 * 1024;
const CLIENTS: ReadonlySet<string> = new Set(['ios', 'macos', 'android']);

export interface Announcement { payload: string; local: string[]; peers: string[] }

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};

/** Tailscale's own ranges. Nothing is ever sent to an address outside them. */
function overlay(ip: string): boolean {
  if (isIPv4(ip)) { const [first, second] = ip.split('.').map(Number); return first === 100 && second! >= 64 && second! < 128; }
  return isIP(ip) === 6 && /^fd7a:115c:a1e0:/i.test(ip);
}

const addresses = (node: Json): string[] =>
  Array.isArray(node.TailscaleIPs) ? node.TailscaleIPs.filter((ip): ip is string => typeof ip === 'string' && overlay(ip)) : [];

/** The part of a device's name after its own, which is the tailnet's. */
function tailnetOf(node: Json): string | null {
  const name = typeof node.DNSName === 'string' ? node.DNSName.replace(/\.+$/, '') : '';
  const dot = name.indexOf('.');
  return dot < 0 ? null : name.slice(dot + 1).toLowerCase();
}

/**
 * What to send and to whom, or null when there's nothing to say. Only while Tailscale is connected and its private route
 * leads here and nowhere else, and never while that route is public.
 */
export function announcement(origin: string, localPort: number, status: unknown, serve: unknown): Announcement | null {
  const client = object(status), routes = object(serve), self = object(client.Self);
  const { host, hostname, port } = new URL(origin);
  const tailnet = tailnetOf(self);
  if (client.BackendState !== 'Running' || !tailnet || String(self.DNSName).replace(/\.+$/, '').toLowerCase() !== hostname) return null;
  const key = port ? host : `${hostname}:443`;
  const handlers = object(object(object(routes.Web)[key]).Handlers);
  const leadsHere = object(object(routes.TCP)[port || '443']).HTTPS === true
    && Object.keys(handlers).length === 1 && object(handlers['/']).Proxy === `http://127.0.0.1:${localPort}`;
  if (!leadsHere || object(routes.AllowFunnel)[key] === true) return null;
  const local = addresses(self);
  const peers = Object.values(object(client.Peer)).map(object)
    .filter(peer => CLIENTS.has(String(peer.OS).toLowerCase()) && peer.Online === true && peer.Expired !== true && peer.ShieldsUp !== true
      && peer.ShareeNode !== true && tailnetOf(peer) === tailnet)
    .flatMap(peer => addresses(peer).filter(ip => local.some(own => isIPv4(own) === isIPv4(ip))).sort((a, b) => Number(isIPv4(b)) - Number(isIPv4(a))).slice(0, 1));
  return peers.length ? { payload: `fn-internet/1 ${origin}`, local, peers: [...new Set(peers)].sort() } : null;
}

/** Sends to some of them, and gives back where the next turn starts, so a large tailnet is reached a part at a time. */
export function announce({ payload, local, peers }: Announcement, from: number, port = PHONE_PORT): number {
  const count = Math.min(peers.length, BATCH);
  const targets = Array.from({ length: count }, (_, index) => peers[(from + index) % peers.length]!);
  for (const own of local) {
    const mine = targets.filter(target => isIPv4(target) === isIPv4(own));
    if (!mine.length) continue;
    // Bound to this computer's own tailnet address, so it can only leave through Tailscale. It never listens.
    const socket = createSocket(isIPv4(own) ? 'udp4' : 'udp6');
    let left = mine.length;
    const close = () => { try { socket.close(); } catch { /* Closed already. */ } };
    const sent = () => { if (--left === 0) close(); };
    socket.on('error', close);
    socket.bind({ address: own, port: 0, exclusive: true }, () => { for (const target of mine) socket.send(payload, port, target, sent); });
    socket.unref();
  }
  return (from + count) % peers.length;
}

function program(): string | undefined {
  const known = process.platform === 'darwin' ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']
    : process.platform === 'win32' ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
      : ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/snap/bin/tailscale'];
  return known.find(path => existsSync(path));
}

/** Two fixed reads. What it can't read is null, which announces nothing. */
async function readTailscale(): Promise<{ status: unknown; serve: unknown } | null> {
  const cli = program();
  if (!cli) return null;
  const read = (args: string[]) => new Promise<unknown>(done => {
    // On macOS the app and the command are one program, and without this it takes itself for the app.
    execFile(cli, args, { env: { ...process.env, TAILSCALE_BE_CLI: '1' }, timeout: READ_MS, killSignal: 'SIGKILL', maxBuffer: MAX_STATUS_BYTES, windowsHide: true }, (_error, stdout) => {
      try { done(JSON.parse(stdout)); } catch { done(null); }
    });
  });
  return { status: await read(['status', '--json']), serve: await read(['serve', 'status', '--json']) };
}

export interface AnnounceOptions { origin: string; localPort: number; everyMs?: number; read?: typeof readTailscale; send?: typeof announce }

/** Tells the owner's phones where this server is, now and then every 30 seconds, until it's stopped. */
export function announceToPhones({ origin, localPort, everyMs = EVERY_MS, read = readTailscale, send = announce }: AnnounceOptions): () => void {
  let stopped = false, reading = false, from = 0;
  const turn = async () => {
    if (reading) return;
    reading = true;
    try {
      const tailscale = await read();
      const found = tailscale && announcement(origin, localPort, tailscale.status, tailscale.serve);
      // It may have been stopped while Tailscale answered.
      if (found && !stopped) from = send(found, from);
    } catch { /* Tailscale is the person's own, and may be anything from starting to gone. The next turn asks again. */ }
    finally { reading = false; }
  };
  const timer = setInterval(() => void turn(), everyMs).unref();
  void turn();
  return () => { stopped = true; clearInterval(timer); };
}
