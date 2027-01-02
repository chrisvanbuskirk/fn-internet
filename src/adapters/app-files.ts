import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { validateAgentCliPath } from '../core/agent-clis.js';
import { pidAlive } from '../core/store.js';
import { tailscaleOrigin } from '../core/tailnet.js';

// What a server needs of the desktop app when the app isn't there to start it: the choices the app would have passed as
// arguments, the log it would have opened, and somewhere to say how it's doing.

export const APP_ID = 'com.fninternet.desktop';
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_SETTINGS_BYTES = 256 * 1024;

export interface AppFiles {
  /** The app writes this and the server only reads it. */
  settings: string;
  /** How the server is doing, for an app that finds nobody at the socket. */
  status: string;
  /** Where the app listens to a server it didn't start: a socket, and on Windows a file that says how to reach one. */
  socket: string;
  log: string;
}

/** The folders Tauri gives the app for its settings and its log. The app's own name in them is its identifier. */
export function appFiles(id = APP_ID, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): AppFiles {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/.test(id)) throw new Error('That is not an app identifier.');
  const absolute = (value: string | undefined, otherwise: string) => value && isAbsolute(value) ? value : otherwise;
  const [settings, logs] = platform === 'darwin' ? [join(home, 'Library', 'Application Support', id), join(home, 'Library', 'Logs', id)]
    : platform === 'win32' ? [join(env.APPDATA || join(home, 'AppData', 'Roaming'), id), join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), id, 'logs')]
      : [join(absolute(env.XDG_CONFIG_HOME, join(home, '.config')), id), join(absolute(env.XDG_DATA_HOME, join(home, '.local', 'share')), id, 'logs')];
  return filesBeside(join(settings, 'desktop-settings.json'), join(logs, 'server.log'), platform);
}

/** The same for settings kept somewhere else, as a development copy's are. */
export function filesBeside(settings: string, log = join(dirname(settings), 'server.log'), platform: NodeJS.Platform = process.platform): AppFiles {
  const folder = dirname(resolve(settings));
  // `MEETING_PLACE` in `src-tauri/src/background.rs` is the same name.
  return { settings: resolve(settings), log: resolve(log), status: join(folder, 'server-status.json'), socket: join(folder, platform === 'win32' ? 'server-door.json' : 'server.sock') };
}

const programPath = z.string().refine(value => { try { validateAgentCliPath(value); return true; } catch { return false; } }).nullable().default(null);
const hostPort = z.number().int().min(0).max(65_535);

/** `Settings` in `src-tauri/src/settings.rs`, without what only the shell uses. */
const appSettings = z.object({
  port: hostPort.min(1024).default(4317),
  tailscaleOrigin: z.string().refine(value => { try { return tailscaleOrigin(value) !== undefined; } catch { return false; } }).nullable().default(null),
  tailscaleOnlySelf: z.boolean().default(false),
  // eslint-disable-next-line no-control-regex
  tailscaleUserLogin: z.string().min(1).max(254).regex(/^[^\s\u0000-\u001f\u007f]+$/).nullable().default(null),
  refreshEnabled: z.boolean().default(true),
  refreshHours: z.array(z.number().int().min(0).max(23)).min(1).refine(hours => new Set(hours).size === hours.length).default([7, 12, 19]),
  agentCliPaths: z.object({ claude: programPath, codex: programPath, grok: programPath }).prefault({}),
  podcastTools: z.object({ ffmpeg: programPath, ffprobe: programPath, whisper: programPath, model: programPath }).prefault({}),
});

/** Null when the app has never saved any, which is what a new app starts with too. Empty when they can't be read, which counts as damaged. */
export function readSettings(path: string): string | null {
  try {
    const text = readFileSync(path, 'utf8');
    return text.length > MAX_SETTINGS_BYTES ? '' : text;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? null : '';
  }
}

/**
 * The arguments the app would have started this server with, from the settings it saved. `test/fixtures/app-settings.json`
 * checks this against `arguments` in `src-tauri/src/server.rs`. A damaged file means the defaults, as it does there.
 */
export function settingsArguments(text: string | null): { args: string[]; damaged: boolean } {
  let stored: unknown = {};
  let damaged = false;
  if (text !== null) { try { stored = JSON.parse(text); } catch { damaged = true; } }
  const read = appSettings.safeParse(stored);
  if (!read.success) damaged = true;
  const settings = read.success ? read.data : appSettings.parse({});
  const args = ['--port', String(settings.port)];
  if (settings.tailscaleOrigin) {
    args.push('--tailscale-origin', settings.tailscaleOrigin);
    if (settings.tailscaleOnlySelf && settings.tailscaleUserLogin) args.push('--tailscale-user', settings.tailscaleUserLogin);
  }
  if (settings.refreshEnabled) args.push('--refresh-hours', settings.refreshHours.join(','));
  const { agentCliPaths: agents, podcastTools: tools } = settings;
  for (const [flag, path] of [
    ['--claude-path', agents.claude], ['--codex-path', agents.codex], ['--grok-path', agents.grok],
    ['--podcast-ffmpeg', tools.ffmpeg], ['--podcast-ffprobe', tools.ffprobe], ['--podcast-whisper', tools.whisper], ['--podcast-model', tools.model],
  ] as const) if (path) args.push(flag, path);
  return { args, damaged };
}

function privateFolder(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(path, 0o700);
}

const linked = (path: string): boolean => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

/**
 * The app's own log, written by the server itself. Nothing holds it open, so it can be put aside when it's too long even
 * on a server that runs for months. Like the shell, it never follows a link.
 */
export function logWriter(path: string, limit = MAX_LOG_BYTES): (text: string) => void {
  return text => {
    // A full disk or a missing folder must never stop the server or whatever was being reported.
    try {
      privateFolder(dirname(path));
      if (linked(path)) return;
      const size = (() => { try { return lstatSync(path).size; } catch { return 0; } })();
      if (size > limit) renameSync(path, `${path}.1`);
      const file = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0), 0o600);
      try { if (process.platform !== 'win32') fchmodSync(file, 0o600); writeSync(file, text); }
      finally { closeSync(file); }
    } catch { /* Best effort. */ }
  };
}

/** Never the agent token, or anything else that opens something. `running` is only true while its process is. */
export interface ServiceStatus {
  state: 'starting' | 'running' | 'stopped' | 'failed';
  pid: number;
  /** When it became this. */
  since: string;
  port: number;
  version?: string | undefined;
  dataDir: string;
  error?: { code: string; message?: string | undefined } | undefined;
  /** How many servers in a row before this one ended without a word, right after they started. */
  crashes?: number | undefined;
}

/** The shell's own two limits for a server it started, in `src-tauri/src/server.rs`. */
export const MOST_CRASHES = 5;
const CRASH_WINDOW_MS = 60_000;

/** What the last server's word says of this one. One that was asked to stop, or said why it couldn't run, didn't crash. */
export function crashesBefore(last: ServiceStatus | null, now = Date.now()): number {
  if (!last || !['starting', 'running'].includes(last.state) || !(now - Date.parse(last.since) < CRASH_WINDOW_MS)) return 0;
  return (Number.isInteger(last.crashes) ? last.crashes! : 0) + 1;
}

export function readStatus(path: string): ServiceStatus | null {
  try {
    const status = JSON.parse(readFileSync(path, 'utf8')) as Partial<ServiceStatus> | null;
    return status && ['starting', 'running', 'stopped', 'failed'].includes(String(status.state)) && Number.isInteger(status.pid) ? status as ServiceStatus : null;
  } catch { return null; }
}

export function writeStatus(path: string, status: ServiceStatus): void {
  const partial = `${path}.partial`;
  const text = `${JSON.stringify(status, null, 2)}\n`;
  try {
    privateFolder(dirname(path));
    rmSync(partial, { force: true });
    writeFileSync(partial, text, { mode: 0o600, flag: 'wx' });
    // Windows won't replace a file someone is reading. Half a file reads as none, and then it's read again.
    try { renameSync(partial, path); } catch { writeFileSync(path, text); rmSync(partial, { force: true }); }
  } catch { /* It only says how the server is doing. The server does the same without it. */ }
}

/** Whether another process says it's the one running here, and still is. */
export function heldByAnother(status: ServiceStatus | null): boolean {
  return Boolean(status && status.pid !== process.pid && ['starting', 'running'].includes(status.state) && pidAlive(status.pid));
}
