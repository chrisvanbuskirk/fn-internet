import { execFile } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, posix, win32 } from 'node:path';

export type AgentCliId = 'claude' | 'codex' | 'grok';
export type AgentCliPaths = Partial<Record<AgentCliId, string>>;
export type AgentCliProblem = 'not_found' | 'configured_missing' | 'not_runnable' | 'timed_out';

export interface AgentCliStatus {
  id: AgentCliId;
  name: string;
  installed: boolean;
  path: string | null;
  pathSource: 'configured' | 'found' | null;
  version: string | null;
  /** Null means the CLI ran but its sign-in state could not be read. */
  signedIn: boolean | null;
  method: 'subscription' | 'apiKey' | 'other' | null;
  plan: string | null;
  problem: AgentCliProblem | null;
  loginCommand: string;
  installUrl: string;
}

export interface AgentCliReport {
  available: boolean;
  checkedAt: string | null;
  items: AgentCliStatus[];
}

interface SignIn { signedIn: boolean | null; method: AgentCliStatus['method']; plan: string | null }

const NO_SIGN_IN: SignIn = { signedIn: null, method: null, plan: null };

function parseClaude(output: string): SignIn {
  let data: unknown;
  try { data = JSON.parse(output); } catch { return NO_SIGN_IN; }
  const { loggedIn, authMethod, subscriptionType } = (data ?? {}) as Record<string, unknown>;
  if (typeof loggedIn !== 'boolean') return NO_SIGN_IN;
  if (!loggedIn) return { signedIn: false, method: null, plan: null };
  const subscription = authMethod === 'claude.ai';
  const method = subscription ? 'subscription' : typeof authMethod === 'string' && /key|console/i.test(authMethod) ? 'apiKey' : 'other';
  const plan = subscription && typeof subscriptionType === 'string' && /^[a-z0-9_-]{1,32}$/i.test(subscriptionType) ? subscriptionType : null;
  return { signedIn: true, method, plan };
}

function parseCodex(stdout: string, stderr: string): SignIn {
  // Codex can print this on either stream, next to unrelated warnings.
  const text = `${stdout}\n${stderr}`;
  if (/^logged in using chatgpt/im.test(text)) return { signedIn: true, method: 'subscription', plan: null };
  if (/^logged in using an api key/im.test(text)) return { signedIn: true, method: 'apiKey', plan: null };
  if (/^not logged in/im.test(text)) return { signedIn: false, method: null, plan: null };
  return NO_SIGN_IN;
}

/** `grok models` exits 0 either way, so only its first line says whether it is signed in. */
function parseGrok(stdout: string, stderr: string): SignIn {
  const text = `${stdout}\n${stderr}`;
  if (/^you are logged in with /im.test(text)) return { signedIn: true, method: 'subscription', plan: null };
  if (/^you are using (?:grok_code_)?xai_api_key/im.test(text) || /^model '.*' is using its own api key/im.test(text)) return { signedIn: true, method: 'apiKey', plan: null };
  if (/^you are authenticated via /im.test(text)) return { signedIn: true, method: 'other', plan: null };
  if (/^you are not authenticated/im.test(text) || /^not logged in/im.test(text)) return { signedIn: false, method: null, plan: null };
  return NO_SIGN_IN;
}

const CLIS: Record<AgentCliId, { name: string; authArgs: string[]; parse(stdout: string, stderr: string): SignIn; loginCommand: string; installUrl: string }> = {
  claude: { name: 'Claude Code', authArgs: ['auth', 'status', '--json'], parse: parseClaude, loginCommand: 'claude auth login', installUrl: 'https://code.claude.com/docs/en/setup' },
  codex: { name: 'Codex', authArgs: ['login', 'status'], parse: parseCodex, loginCommand: 'codex login', installUrl: 'https://developers.openai.com/codex/cli' },
  grok: { name: 'Grok Build', authArgs: ['models'], parse: parseGrok, loginCommand: 'grok login', installUrl: 'https://docs.x.ai/build/overview' },
};

/**
 * Grok Build reads hooks, MCP servers, plugins, skills, and instructions from its own home, from other tools' folders in
 * the person's home (`~/.claude`, `~/.cursor`, `~/.agents`), and from the working folder, and `grok agent stdio` has no
 * switch that turns all of them off. So everything of Grok's runs with a private home and a private Grok home, and finds
 * the person's own login through `GROK_AUTH_PATH`. Grok reads and refreshes that file itself, under its own lock beside
 * it, as the person's own copy of Grok does. This app never opens it. These switches turn off what is left.
 */
export const GROK_SWITCHES: Readonly<Record<string, string>> = {
  NO_COLOR: '1', GROK_DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
  GROK_TELEMETRY_ENABLED: '0', GROK_TELEMETRY_TRACE_UPLOAD: '0', GROK_TELEMETRY_MIXPANEL_ENABLED: '0', GROK_FEEDBACK_ENABLED: '0', GROK_ERROR_REPORTING: '0',
  GROK_CLAUDE_MCPS_ENABLED: '0', GROK_CLAUDE_HOOKS_ENABLED: '0', GROK_CLAUDE_SKILLS_ENABLED: '0', GROK_CLAUDE_RULES_ENABLED: '0', GROK_CLAUDE_AGENTS_ENABLED: '0', GROK_CLAUDE_SESSIONS_ENABLED: '0',
  GROK_CURSOR_MCPS_ENABLED: '0', GROK_CURSOR_HOOKS_ENABLED: '0', GROK_CURSOR_SKILLS_ENABLED: '0', GROK_CURSOR_RULES_ENABLED: '0', GROK_CURSOR_AGENTS_ENABLED: '0', GROK_CURSOR_SESSIONS_ENABLED: '0', GROK_CODEX_SESSIONS_ENABLED: '0',
  GROK_MEMORY: '0', GROK_SUBAGENTS: '0', GROK_WEB_FETCH: '0', GROK_LSP_TOOLS: '0', GROK_WORKFLOWS: '0',
  GROK_MANAGED_MCPS_ENABLED: '0', GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: '0', GROK_CAMPAIGNS: '0', GROK_RELAY_SYNC_ENABLED: '0',
  // Each of these asks a model something about the conversation on the person's plan, outside the turn.
  GROK_TURN_SUMMARY: '0', GROK_SESSION_RECAP: '0', GROK_PROMPT_SUGGESTIONS: '0', GROK_AUTO_WAKE: '0', GROK_SESSION_SEARCH: '0',
  GROK_FOLDER_TRUST: '1', GROK_STORAGE_MODE: 'local',
};

/** The private Grok home's own settings, as a belt to the switches' braces. A permission prompt for anything else stops the turn. */
export const GROK_CONFIG_TOML = [
  'disable_web_search = true', '',
  '[cli]', 'use_leader = false', 'auto_update = false', '',
  '[features]', 'codebase_indexing = false', '',
  '[subagents]', 'enabled = false', '',
  '[memory]', 'enabled = false', '',
  '[workflows]', 'enabled = false', '',
  '[permission]', 'allow = ["MCPTool(fn-internet__*)"]', 'deny = ["Bash", "Edit", "Write", "WebFetch", "WebSearch"]', '',
].join('\n');

/** Where the person's own Grok keeps its login: their `GROK_HOME`, or `.grok` in their home. */
export function grokAuthPath(environment: NodeJS.ProcessEnv): string | null {
  const own = environment.GROK_HOME;
  const home = environment.HOME ?? environment.USERPROFILE;
  const grokHome = own && isAbsolute(own) ? own : home && isAbsolute(home) ? join(home, '.grok') : null;
  return grokHome ? join(grokHome, 'auth.json') : null;
}

/** A link would be replaced by Grok's next refresh, leaving the file it pointed at with a used-up token. Only the link itself is looked at. */
export function grokAuthIsLink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return false; }
}

/** Makes one private home and Grok home under `root`, empty except for this app's settings. */
export function prepareGrokHomes(root: string): { home: string; grokHome: string } {
  const home = join(root, 'home');
  const grokHome = join(root, 'grok');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(grokHome, { recursive: true, mode: 0o700 });
  writeFileSync(join(grokHome, 'config.toml'), GROK_CONFIG_TOML, { mode: 0o600 });
  return { home, grokHome };
}

const OTHER_HOMES = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'GROK_AUTH_PATH'];

/** The environment Grok runs with: the clean one, with private homes, the switches, and the person's login file. */
export function grokEnvironment(base: NodeJS.ProcessEnv, homes: { home: string; grokHome: string }, authPath: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...base };
  for (const key of OTHER_HOMES) delete environment[key];
  environment.HOME = homes.home;
  if (environment.USERPROFILE !== undefined) environment.USERPROFILE = homes.home;
  return { ...environment, ...GROK_SWITCHES, GROK_HOME: homes.grokHome, GROK_AUTH_PATH: authPath };
}

// A program's sign-in belongs to its own configuration. Keys in this app's environment must not reach it or count as a login.
const PASSED_ENVIRONMENT = [
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
  'SystemRoot', 'SystemDrive', 'windir', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)',
  'PATHEXT', 'ComSpec', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN',
];
const MAX_OUTPUT_BYTES = 64 * 1024;
const SHELL_PATH_MARKER = '__FN_INTERNET_PATH__';

/** A binary path names a program to run, so it must be exact and safe to pass to a Windows launcher. */
export function validateAgentCliPath(value: string, platform: NodeJS.Platform = process.platform): string {
  const path = platform === 'win32' ? win32 : posix;
  // eslint-disable-next-line no-control-regex
  if (!path.isAbsolute(value) || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value) || (platform === 'win32' && /["&|<>^%!]/.test(value))) {
    throw new Error('Use the full path to the program.');
  }
  return value;
}

function defaultDirectories(): string[] {
  const home = homedir();
  if (process.platform === 'win32') {
    return [join(home, '.local', 'bin'), join(home, '.grok', 'bin'), ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : [])];
  }
  return [join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.grok', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'), join(home, '.volta', 'bin')];
}

/** Apps opened from a desktop do not get the terminal's PATH, where these tools are usually installed. */
function readLoginShellPath(environment: NodeJS.ProcessEnv): Promise<string | null> {
  const shell = environment.SHELL;
  if (process.platform === 'win32' || !shell || !isAbsolute(shell)) return Promise.resolve(null);
  return new Promise(done => {
    const child = execFile(shell, ['-ilc', `printf '${SHELL_PATH_MARKER}%s${SHELL_PATH_MARKER}' "$PATH"`], { timeout: 3_000, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true }, (_error, stdout) => {
      done(stdout.split(SHELL_PATH_MARKER)[1] ?? null);
    });
    child.stdin?.end();
  });
}

function runnable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch { return false; }
}

function directories(value: string | null | undefined): string[] {
  // A relative entry would run whatever sits in the working directory.
  return (value ?? '').split(delimiter).filter(entry => entry && isAbsolute(entry));
}

export interface AgentCliDetectorOptions {
  /** An empty private folder, so no project's hooks or settings apply to these commands. */
  workDirectory: string;
  /** Where Grok's private homes go. Defaults to a folder beside the working folder. */
  grokDirectory?: string;
  paths?: AgentCliPaths;
  environment?: NodeJS.ProcessEnv;
  wellKnownDirectories?: string[];
  loginShellPath?: () => Promise<string | null>;
  timeoutMs?: number;
  cooldownMs?: number;
  now?: () => number;
}

/**
 * Finds installed agent CLIs and reads whether they are signed in. It runs only fixed status
 * commands, makes no model request, keeps only the fields below, and never stores their output.
 */
export class AgentCliDetector {
  private readonly environment: NodeJS.ProcessEnv;
  private readonly wellKnown: string[];
  private readonly loginShell: () => Promise<string | null>;
  private readonly timeoutMs: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private report: AgentCliReport | null = null;
  private readonly searchPaths = new Map<AgentCliId, { path: string; searchPath: string }>();
  private running: Promise<AgentCliReport> | null = null;

  constructor(private readonly options: AgentCliDetectorOptions) {
    this.environment = options.environment ?? process.env;
    this.wellKnown = options.wellKnownDirectories ?? defaultDirectories();
    this.loginShell = options.loginShellPath ?? (() => readLoginShellPath(this.environment));
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.cooldownMs = options.cooldownMs ?? 10_000;
    this.now = options.now ?? Date.now;
  }

  /** The last result, checking only if nothing has been checked yet. */
  status(): Promise<AgentCliReport> {
    return this.report ? Promise.resolve(this.report) : this.check();
  }

  /**
   * How to start a CLI that the last check found, with the same clean environment. For Grok, also where its
   * private homes go and the person's login file, which the runtime passes on with `grokEnvironment`.
   */
  launch(id: AgentCliId): { path: string; environment: NodeJS.ProcessEnv; grok?: { directory: string; authPath: string | null } } | null {
    const found = this.searchPaths.get(id);
    if (!found) return null;
    const launch = { path: found.path, environment: this.childEnvironment(found.searchPath) };
    return id === 'grok' ? { ...launch, grok: { directory: this.grokDirectory, authPath: grokAuthPath(this.environment) } } : launch;
  }

  private get grokDirectory(): string {
    return this.options.grokDirectory ?? join(dirname(this.options.workDirectory), 'agent-cli-grok');
  }

  /** Grok's status commands run as the agent does, with private homes, so what they say is what a session will see. */
  private grokStatusEnvironment(searchPath: string): NodeJS.ProcessEnv | null {
    const authPath = grokAuthPath(this.environment);
    if (!authPath) return null;
    return grokEnvironment(this.childEnvironment(searchPath), prepareGrokHomes(join(this.grokDirectory, 'status')), authPath);
  }

  /** Checks again, unless a check just ran or is running (or `force` bypasses the cooldown). */
  refresh(force = false): Promise<AgentCliReport> {
    if (!force) {
      const last = this.report?.checkedAt ? Date.parse(this.report.checkedAt) : null;
      if (this.report && last !== null && this.now() - last < this.cooldownMs) return Promise.resolve(this.report);
    }
    return this.check();
  }

  private check(): Promise<AgentCliReport> {
    this.running ??= this.run().finally(() => { this.running = null; });
    return this.running;
  }

  private async run(): Promise<AgentCliReport> {
    mkdirSync(this.options.workDirectory, { recursive: true, mode: 0o700 });
    let shellPath: string | null | undefined;
    const fromShell = async () => {
      if (shellPath === undefined) shellPath = await this.loginShell().catch(() => null);
      return directories(shellPath);
    };
    const items = [];
    for (const id of Object.keys(CLIS) as AgentCliId[]) items.push(await this.inspect(id, fromShell));
    this.report = { available: true, checkedAt: new Date(this.now()).toISOString(), items };
    return this.report;
  }

  private findIn(id: AgentCliId, searched: string[]): string | null {
    const names = process.platform === 'win32' ? [`${id}.exe`, `${id}.cmd`] : [id];
    for (const directory of searched) {
      for (const name of names) {
        const path = join(directory, name);
        if (runnable(path)) return path;
      }
    }
    return null;
  }

  private async inspect(id: AgentCliId, fromShell: () => Promise<string[]>): Promise<AgentCliStatus> {
    const cli = CLIS[id];
    this.searchPaths.delete(id);
    const base: AgentCliStatus = { id, name: cli.name, installed: false, path: null, pathSource: null, version: null, ...NO_SIGN_IN, problem: null, loginCommand: cli.loginCommand, installUrl: cli.installUrl };
    const configured = this.options.paths?.[id];
    const inherited = [...directories(this.environment.PATH), ...this.wellKnown];
    let path: string | null;
    if (configured) {
      // A chosen path is never silently replaced by another program.
      if (!runnable(configured)) return { ...base, path: configured, pathSource: 'configured', problem: 'configured_missing' };
      path = configured;
    } else {
      path = this.findIn(id, inherited) ?? this.findIn(id, await fromShell());
      if (!path) return { ...base, problem: 'not_found' };
    }
    const found = { ...base, installed: true, path, pathSource: configured ? 'configured' as const : 'found' as const };
    const searchPath = [...new Set([dirname(path), ...inherited, ...await this.childDirectories(fromShell, path)])].join(delimiter);
    this.searchPaths.set(id, { path, searchPath });
    const grok = id === 'grok' ? this.grokStatusEnvironment(searchPath) : undefined;
    const environment = grok ?? this.childEnvironment(searchPath);
    const version = await this.execute(path, ['--version'], environment);
    if (version.timedOut) return { ...found, problem: 'timed_out' };
    if (version.failed) return { ...found, problem: 'not_runnable' };
    const versionText = /\d+\.\d+\.\d+[\w.+-]*/.exec(version.stdout)?.[0] ?? null;
    // With no home to find a login in, or a login that is a link, nothing reads it.
    if (grok === null) return { ...found, version: versionText };
    const authPath = id === 'grok' ? grokAuthPath(this.environment) : null;
    if (authPath && grokAuthIsLink(authPath)) return { ...found, version: versionText };
    let auth = await this.execute(path, cli.authArgs, environment);
    if (auth.timedOut) return { ...found, version: versionText, problem: 'timed_out' };
    let signIn = cli.parse(auth.stdout, auth.stderr);
    // An expired token prints the signed-out line while Grok refreshes it, so a second look tells that from signing out.
    if (id === 'grok' && signIn.signedIn === false) {
      auth = await this.execute(path, cli.authArgs, environment);
      if (!auth.timedOut) signIn = cli.parse(auth.stdout, auth.stderr);
    }
    return { ...found, version: versionText, ...signIn };
  }

  private async childDirectories(fromShell: () => Promise<string[]>, path: string): Promise<string[]> {
    // A script launcher needs its runtime on PATH. Its own folder usually has it, so skip the login shell then.
    return runnable(join(dirname(path), process.platform === 'win32' ? 'node.exe' : 'node')) ? [] : fromShell();
  }

  private childEnvironment(searchPath: string): NodeJS.ProcessEnv {
    const environment: NodeJS.ProcessEnv = { PATH: searchPath, NO_COLOR: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    for (const key of PASSED_ENVIRONMENT) if (this.environment[key] !== undefined) environment[key] = this.environment[key];
    return environment;
  }

  private execute(path: string, args: string[], environment: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string; timedOut: boolean; failed: boolean }> {
    const launcher = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(path);
    // Windows runs .cmd files only through cmd.exe. The path is validated and the arguments are fixed words.
    const file = launcher ? (this.environment.ComSpec ?? 'cmd.exe') : path;
    const fileArgs = launcher ? ['/d', '/s', '/c', `""${path}" ${args.join(' ')}"`] : args;
    return new Promise(done => {
      const child = execFile(file, fileArgs, {
        cwd: this.options.workDirectory, env: environment, timeout: this.timeoutMs, maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true, windowsVerbatimArguments: launcher,
      }, (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        const timedOut = Boolean((error as { killed?: boolean } | null)?.killed);
        // A nonzero exit is how these commands report being signed out, so only failing to run counts as failure.
        done({ stdout, stderr, timedOut, failed: !timedOut && Boolean(error) && typeof code !== 'number' });
      });
      child.stdin?.end();
      child.on('error', () => {});
    });
  }
}
