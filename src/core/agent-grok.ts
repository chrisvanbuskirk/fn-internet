import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { AgentModel, AgentRuntime, RuntimeEvent, RuntimeStatus, TurnInput } from './agent.js';
import { grokAuthIsLink, grokEnvironment, prepareGrokHomes, type AgentCliDetector } from './agent-clis.js';
import { brokenVersionProblem, cliVersionState } from './agent-cli-versions.js';

export type GrokSpawn = (path: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ['pipe', 'pipe', 'ignore'] }) => ChildProcessWithoutNullStreams;
type Launch = NonNullable<ReturnType<AgentCliDetector['launch']>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Our tools reach Grok as an MCP server inside this process, over the same pipe. Grok names each tool `server__tool`. */
const SERVER = 'fn-internet';
const SERVER_ID = 'fn-internet';
const PROFILE = 'fn-internet';
const HOOK_ID = 'fn-internet-gate';
export const grokToolName = (name: string) => `${SERVER}__${name}`;
/**
 * The only tools the model is shown. `use_tool` calls an MCP tool by name, which can only be ours, and `search_tool`
 * lists them. Grok keeps both under any allowlist.
 */
export const GROK_DISPATCH_TOOLS: readonly string[] = ['search_tool', 'use_tool'];
/** Grok also offers models that run at other companies. The provider here is xAI, so only Grok's own run. */
export const isGrokModel = (id: unknown): id is string => typeof id === 'string' && /^grok-[A-Za-z0-9._-]{1,80}$/.test(id);

const START_TIMEOUT_MS = 30_000;
const HOOK_TIMEOUT_S = 600;
const TOOLS_READY_MS = 15_000;
const EXIT_TIMEOUT_MS = 3_000;
// 8 MiB accommodates echoed payloads when an inline image up to 3.5 MB (4.67 MB base64) is attached.
const MAX_LINE_CHARS = 8 * 1024 * 1024;
const MAX_MODEL_TURNS = 16;
// A run's folder this old belongs to a run that ended without removing it, such as when a server stopped.
const STALE_RUN_MS = 6 * 60 * 60 * 1000;
const RATE_LIMITED = -32003;
const AUTH_REQUIRED = -32000;
const SIGNED_OUT = 'Grok Build is not signed in. Run grok login in a terminal, then check again in Settings → Agent.';
const USAGE_LIMIT = 'Your Grok usage limit has been reached. Try again later.';
const GENERIC = 'Grok Build stopped unexpectedly. Try again.';
const TOO_MANY_STEPS = 'The agent used too many steps and was stopped.';

/** Top-level flags `grok agent stdio` takes. `--tools` does not reach it, so the tool allowlist is the session's agent profile. */
export const grokArguments = (model?: string | null) => ['--permission-mode', 'default', '--disable-web-search', 'agent', ...(isGrokModel(model) ? ['--model', model] : []), '--no-leader', 'stdio'];

/**
 * The agent definition the session runs. Any tool list Grok can't parse, or a name it doesn't know, falls back to its full
 * toolset, so `mcp__` keeps the list valid and the session-start check confirms it held.
 */
export function grokProfile(system: string, maxTurns = MAX_MODEL_TURNS) {
  const prompt = `${system}\n\nYour tools are on the ${SERVER} server. Call one with use_tool, naming it ${SERVER}__ and the tool's name, such as ${grokToolName('item_read')}.`;
  return { name: PROFILE, description: 'The on-board agent of fn internet.', tools: [`mcp__${SERVER}`], injectDefaultTools: false, discoverSkills: false, agentsMd: false, maxTurns, promptMode: 'full', promptBody: prompt };
}

export function grokSessionParams(cwd: string, system: string, maxTurns = MAX_MODEL_TURNS) {
  return {
    cwd, mcpServers: [],
    _meta: {
      agentProfile: grokProfile(system, maxTurns),
      'x.ai/mcp/servers': [{ name: SERVER, serverId: SERVER_ID }],
      // Asked before every tool call, ahead of Grok's own permission check. Grok lets a call through when its hook doesn't answer
      // in time, so this is the longest it takes. Only tools in the session could get through that way, and those are ours.
      'x.ai/hooks': { PreToolUse: [{ matcher: '*', hookCallbackIds: [HOOK_ID], timeout: HOOK_TIMEOUT_S }] },
      askUserQuestion: false,
    },
  };
}

function samePath(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false;
  try { return realpathSync(a) === realpathSync(b); } catch { return a === b; }
}

/** The start check on `initialize`. It has to be able to ask this app about each tool call, and to take our tools. */
export function checkGrokInitialize(result: Json | null | undefined): string | null {
  if (result?.protocolVersion !== 1) return 'it speaks a version of the agent protocol this app does not know';
  const hooks = result?.agentCapabilities?._meta?.['x.ai/hooks'];
  if (!Array.isArray(hooks?.blockingEvents) || !hooks.blockingEvents.includes('pre_tool_use') || !Array.isArray(hooks?.decisions) || !hooks.decisions.includes('deny')) return 'it cannot let this app check each tool call';
  if (result?._meta?.['x.ai/mcp/sdk'] !== true) return 'it cannot take this app\'s tools';
  return null;
}

export interface GrokSessionReport { info: Json | null; commands: Json | null; mcp: Json | null; hooks: Json | null }

/**
 * The session-start check, on what Grok reports once the session is open: the agent it runs, how many tools the model is
 * shown, every tool in the session, its MCP servers, and its hooks. Returns the problem, if there is one.
 */
export function checkGrokSession(report: GrokSessionReport, expected: { tools: readonly string[]; cwd: string }): string | null {
  const { info, commands, mcp, hooks } = report;
  if (info?.agentName !== PROFILE) return 'it is not running this app\'s agent';
  if (!samePath(info?.cwd, expected.cwd)) return 'it is not in the empty working folder';
  if (!isGrokModel(info?.model)) return 'its model is not one of Grok\'s own';
  const shown = info?.context?.toolDefinitionsCount;
  if (typeof shown !== 'number' || shown > GROK_DISPATCH_TOOLS.length) return 'the model is shown tools this app did not give it';
  if (!Array.isArray(commands?.tools)) return 'it did not report its tools';
  const allowed = new Set([...GROK_DISPATCH_TOOLS, ...expected.tools.map(grokToolName)]);
  const other = (commands.tools as unknown[]).filter(tool => typeof tool !== 'string' || !allowed.has(tool));
  if (other.length) return `it has tools this app did not give it (${other.slice(0, 5).map(String).join(', ')})`;
  // Skills shipped inside Grok are its own text. Any other, from a person's or a project's folder, is not ours.
  const own = (Array.isArray(commands?.commands) ? commands.commands : []).find((command: Json) => command?._meta?.scope !== undefined && command._meta.scope !== 'bundled');
  if (own) return 'it loaded a skill of its own';
  if (!Array.isArray(mcp?.servers) || mcp?.sessionMcpResolved !== true) return 'it did not report its MCP servers';
  if (mcp.servers.some((server: Json) => server?.name !== SERVER)) return 'it loaded another MCP server';
  if (mcp.servers.find((server: Json) => server?.name === SERVER)?.session?.status !== 'ready') return 'this app\'s tools did not start';
  if (!Array.isArray(hooks?.hooks)) return 'it did not report its hooks';
  if (hooks.hooks.length) return 'it loaded a hook';
  return null;
}

const FILE_KEYS = ['tool_input_file', 'file'];
/** `use_tool` can read a tool's arguments from a local file. This app never offers that, so a call that asks for it is not ours. */
const readsFile = (input: unknown) => Boolean(input && typeof input === 'object' && FILE_KEYS.some(key => Object.hasOwn(input as object, key)));

/** What the PreToolUse hook answers. Grok names the real target here, so `use_tool` shows as the tool it calls. */
export function grokHookDecision(params: Json | null | undefined, ours: ReadonlySet<string>): { allow: boolean; name: string } {
  const event = String(params?.hookEventName ?? '');
  if (event !== 'pre_tool_use' && event !== 'PreToolUse') return { allow: true, name: '' };
  const name = String(params?.toolName ?? '');
  if (params?.toolInputTruncated !== false || readsFile(params?.toolInput)) return { allow: false, name };
  return { allow: name === 'search_tool' || ours.has(name), name };
}

/** Why a tool call update is not ours, or null. A tool Grok runs on its own servers never reaches the hook, so it is caught here. */
export function grokToolCallRefusal(update: Json, ours: ReadonlySet<string>): string | null {
  if (update?._meta?.backend === true || update?.rawInput?.backend === true) return String(update?.title ?? 'a hosted tool');
  if (readsFile(update?.rawInput)) return 'use_tool with a file';
  const target = update?.rawInput?.tool_name;
  if (target !== undefined && !ours.has(String(target))) return String(target);
  return null;
}

class Refused extends Error {}
const fail = (code: 'refused_start' | 'usage_limit' | 'runtime_failed', message: string): RuntimeEvent => ({ type: 'failed', code, message });
const methodOf = (method: unknown) => String(method ?? '').replace(/^_/, '');

/** A small JSON-RPC client over the program's stdin and stdout. Grok's own extension methods carry a leading `_`. */
class GrokClient {
  private next = 1;
  private readonly waiting = new Map<number, { resolve(value: Json): void; reject(error: Error & { code?: unknown }): void }>();
  private resolveExited!: () => void;
  private exitTimer: ReturnType<typeof setTimeout> | null = null;
  private killTimer: ReturnType<typeof setTimeout> | null = null;
  private hasExited = false;
  closed = false;
  /** Settles once the program has ended, or after a few seconds once closed if it won't. */
  readonly exited: Promise<void>;

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly onMessage: (message: Json) => void, private readonly onExit: () => void, private readonly exitTimeoutMs = EXIT_TIMEOUT_MS) {
    this.exited = new Promise(resolve => {
      this.resolveExited = () => {
        if (this.exitTimer) { clearTimeout(this.exitTimer); this.exitTimer = null; }
        if (this.killTimer) { clearTimeout(this.killTimer); this.killTimer = null; }
        resolve();
      };
      const finish = () => { this.hasExited = true; this.resolveExited(); };
      child.once('exit', finish);
      child.once('error', finish);
    });
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      if (line.length > MAX_LINE_CHARS) return;
      let message: Json;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id !== undefined && !message.method) {
        const pending = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) pending?.reject(Object.assign(new Error('Grok refused a request.'), { code: message.error.code }));
        else pending?.resolve(message.result ?? {});
      } else this.onMessage(message);
    });
    const ended = () => {
      this.closed = true;
      for (const pending of this.waiting.values()) pending.reject(new Error('Grok stopped.'));
      this.waiting.clear();
      this.onExit();
    };
    child.once('error', ended);
    child.once('exit', ended);
    child.stdin.on('error', () => {});
  }

  private write(message: unknown): void {
    if (!this.closed) this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message as object })}\n`);
  }

  request(method: string, params: unknown, timeoutMs = START_TIMEOUT_MS): Promise<Json> {
    return new Promise((resolve, reject) => {
      if (this.closed) { reject(new Error('Grok stopped.')); return; }
      const id = this.next++;
      const timer = timeoutMs > 0 ? setTimeout(() => { this.waiting.delete(id); reject(new Error('Grok did not answer in time.')); }, timeoutMs) : undefined;
      this.waiting.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void { this.write({ method, params }); }
  respond(id: unknown, result: unknown): void { this.write({ id, result }); }
  respondError(id: unknown): void { this.write({ id, error: { code: -32601, message: 'Not available.' } }); }
  /**
   * Ends its input first, so a refusal or a cancel just written still reaches it, then ends the program. Nothing it asks
   * after this is answered, and every tool call waits on an answer, so nothing runs in between.
   */
  close(): void {
    if (!this.hasExited && !this.exitTimer) {
      this.exitTimer = setTimeout(this.resolveExited, this.exitTimeoutMs);
      this.exitTimer.unref();
    }
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.end();
    this.killTimer = setTimeout(() => this.child.kill(), 200);
    this.killTimer.unref();
  }
}

/**
 * Runs the person's own signed-in Grok Build over its agent protocol (ACP), with private homes, an agent profile that
 * leaves the model only `use_tool` and `search_tool`, our tools as an MCP server in this process, and a hook on every call.
 */
export class GrokRuntime implements AgentRuntime {
  readonly id = 'grok-build';
  readonly name = 'Grok';
  private readonly detector: Pick<AgentCliDetector, 'status' | 'launch'>;
  private readonly workDirectory: string;
  private readonly version: string;
  private readonly spawn: GrokSpawn;
  private readonly toolsReadyMs: number;
  private readonly exitTimeoutMs: number;

  constructor(options: { detector: Pick<AgentCliDetector, 'status' | 'launch'>; workDirectory: string; appVersion?: string; spawn?: GrokSpawn; toolsReadyMs?: number; exitTimeoutMs?: number }) {
    this.toolsReadyMs = options.toolsReadyMs ?? TOOLS_READY_MS;
    this.exitTimeoutMs = options.exitTimeoutMs ?? EXIT_TIMEOUT_MS;
    this.detector = options.detector;
    this.workDirectory = options.workDirectory;
    this.version = options.appVersion ?? 'dev';
    this.spawn = options.spawn ?? nodeSpawn as unknown as GrokSpawn;
  }

  async status(): Promise<RuntimeStatus> {
    const cli = (await this.detector.status()).items.find(item => item.id === 'grok');
    const version = cli?.version ?? null;
    const known = cliVersionState('grok', version);
    const authPath = this.detector.launch('grok')?.grok?.authPath ?? null;
    const problem = !cli?.installed ? 'Grok Build is not installed. Set it up in Settings → Agent.'
      : process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(cli.path ?? '') ? 'This copy of Grok Build is a script launcher, which the agent cannot start.'
        : cli.problem ? 'Grok Build could not be run. Check it in Settings → Agent.'
          : known.broken && version ? brokenVersionProblem('Grok Build', version, known.broken)
          : authPath && grokAuthIsLink(authPath) ? 'Grok Build keeps its sign-in in a linked file, which the agent cannot use safely. Sign in again with grok login.'
            : cli.signedIn === false ? SIGNED_OUT
              : cli.signedIn === null ? 'Could not read whether Grok Build is signed in. Check it in Settings → Agent.'
                // Grok has no spending limit to set, so a key could run up a bill.
                : cli.method === 'apiKey' ? 'Grok Build is signed in with an API key, and the agent only runs Grok on a SuperGrok or X Premium+ plan, because Grok has no spending limit to set.'
                  : cli.method !== 'subscription' ? 'Grok Build is signed in without a Grok plan, and the agent only runs Grok on a SuperGrok or X Premium+ plan.' : null;
    return {
      id: this.id, name: this.name, provider: 'xAI', dataUrl: 'https://x.ai/legal/privacy-policy',
      ready: !problem, version, method: cli?.method ?? null, plan: cli?.plan ?? null,
      versionChecked: known.checked, problem,
    };
  }

  /** One run's private homes, removed when it ends. Grok keeps its sessions there, and it has no way not to. */
  private homes(launch: Launch): { root: string; home: string; grokHome: string; authPath: string } {
    const grok = launch.grok;
    if (!grok?.authPath) throw new Refused('it has no home to find its sign-in in');
    if (grokAuthIsLink(grok.authPath)) throw new Refused('its sign-in is a linked file');
    // Another program on this library may be running Grok too, so only a folder far older than any turn is removed.
    try {
      for (const entry of readdirSync(grok.directory)) {
        const path = join(grok.directory, entry);
        if (entry.startsWith('run-') && Date.now() - statSync(path).mtimeMs > STALE_RUN_MS) rmSync(path, { recursive: true, force: true });
      }
    } catch { /* None yet. */ }
    const root = join(grok.directory, `run-${randomBytes(8).toString('hex')}`);
    return { root, ...prepareGrokHomes(root), authPath: grok.authPath };
  }

  private open(launch: Launch, homes: { home: string; grokHome: string; authPath: string }, model: string | null | undefined, onMessage: (message: Json) => void, onExit: () => void): GrokClient {
    const child = this.spawn(launch.path, grokArguments(model), { cwd: this.workDirectory, env: grokEnvironment(launch.environment, homes, homes.authPath), stdio: ['pipe', 'pipe', 'ignore'] });
    return new GrokClient(child, onMessage, onExit, this.exitTimeoutMs);
  }

  private async initialize(client: GrokClient): Promise<Json> {
    // Saying the window can read and write files and run commands sends every such request here, where each is refused.
    // It also stops `use_tool` reading a tool's arguments from a file, which needs Grok's own file access.
    return client.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true }, clientInfo: { name: 'fn_internet', title: 'fn internet', version: this.version } });
  }

  /** What this login can run, from `initialize` alone. No session starts, so no model is asked anything. */
  async models(): Promise<AgentModel[]> {
    const launch = this.detector.launch('grok');
    if (!launch) return [];
    const homes = this.homes(launch);
    const client = this.open(launch, homes, null, () => {}, () => {});
    try {
      const result = await this.initialize(client);
      const state = result?._meta?.modelState ?? {};
      const rows = (Array.isArray(state.availableModels) ? state.availableModels : []) as Json[];
      return rows.filter(row => isGrokModel(row?.modelId)).map(row => ({
        id: String(row.modelId), name: typeof row.name === 'string' && row.name ? row.name : String(row.modelId),
        description: typeof row.description === 'string' && row.description ? row.description : null, isDefault: row.modelId === state.currentModelId,
      }));
    } finally {
      await this.end(client, homes.root);
    }
  }

  async *turn(input: TurnInput, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    const launch = this.detector.launch('grok');
    if (!launch) { yield fail('refused_start', 'Grok Build could not be found.'); return; }
    if ((await this.status()).method !== 'subscription') { yield fail('refused_start', 'Grok Build was stopped before answering, because it is not signed in on a Grok plan.'); return; }
    const queue: Json[] = [];
    let wake: (() => void) | null = null;
    let ended = false;
    const push = () => { wake?.(); wake = null; };
    let client: GrokClient | null = null;
    let homes: ReturnType<GrokRuntime['homes']> | null = null;
    let sessionId: string | null = null;
    const onAbort = () => {
      if (sessionId) client?.notify('session/cancel', { sessionId, _meta: { cancelTrigger: 'ctrl_c' } });
      ended = true;
      push();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) return;
    const ours = new Set(input.tools.map(tool => grokToolName(tool.name)));
    const names = new Set(input.tools.map(tool => tool.name));
    let prompting = false;
    // A tool call arrives as an MCP request from Grok, answered here and nowhere else.
    const mcp = async (message: Json): Promise<Json> => {
      const reply = (result: unknown) => ({ jsonrpc: '2.0', id: message?.id ?? null, result });
      if (message?.method === 'initialize') return reply({ protocolVersion: typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: SERVER, version: this.version } });
      if (message?.method === 'ping') return reply({});
      if (message?.method === 'tools/list') return reply({ tools: input.tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.jsonSchema })) });
      if (message?.method === 'tools/call') {
        const name = message.params?.name;
        if (!prompting || typeof name !== 'string' || !names.has(name)) throw new Refused(`it tried to use ${String(name)}`);
        const result = await input.callTool(name, message.params?.arguments ?? {}) as { status?: unknown };
        return reply({ content: [{ type: 'text', text: JSON.stringify(result) }], isError: !(result?.status === 'ok' || result?.status === 'pending') });
      }
      return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32601, message: 'Not available.' } };
    };
    try {
      homes = this.homes(launch);
      client = this.open(launch, homes, input.model, message => { queue.push(message); push(); }, () => { ended = true; push(); });
      const initialized = await this.initialize(client);
      const initProblem = checkGrokInitialize(initialized);
      if (initProblem) throw new Refused(initProblem);
      if (input.images?.length && initialized?.agentCapabilities?.promptCapabilities?.image !== true) {
        throw new Refused('it does not support image attachments');
      }
      const created = await client.request('session/new', grokSessionParams(this.workDirectory, input.system, input.maxTurns ?? MAX_MODEL_TURNS)).catch((error: { code?: unknown }) => {
        throw error?.code === AUTH_REQUIRED ? new Refused('it is not signed in') : error;
      });
      sessionId = typeof created?.sessionId === 'string' ? created.sessionId : null;
      if (!sessionId) throw new Refused('it did not open a session');

      // Grok starts our MCP server once the session is open. Until it reports it ready, the check would see no tools.
      const deadline = Date.now() + this.toolsReadyMs;
      for (;;) {
        const message = queue.shift();
        if (!message) {
          if (ended) throw new Refused('it stopped while starting');
          if (Date.now() > deadline) break;
          await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, 200).unref(); });
          continue;
        }
        if (message.id !== undefined && message.method) {
          const method = methodOf(message.method);
          if (method === 'x.ai/mcp/sdk_call' && message.params?.serverId === SERVER_ID) client.respond(message.id, await mcp(message.params?.message));
          else if (method === 'x.ai/hooks/run') throw new Refused('it tried to use a tool before it was asked anything');
          else { client.respondError(message.id); throw new Refused(`it asked for ${method}`); }
          continue;
        }
        const method = methodOf(message.method);
        if (method === 'x.ai/mcp/server_status' && message.params?.name === SERVER && message.params?.status === 'ready') break;
      }
      const ask = (method: string) => client!.request(`_x.ai/${method}`, { sessionId }).catch(() => null);
      const info = await ask('session/info');
      const commands = await ask('commands/list');
      const servers = await ask('mcp/list');
      const hooks = await ask('hooks/list');
      const problem = checkGrokSession({ info: info?.result ?? info, commands, mcp: servers?.result ?? servers, hooks: hooks?.result ?? hooks }, { tools: input.tools.map(tool => tool.name), cwd: this.workDirectory });
      if (problem) throw new Refused(problem);
      if (signal.aborted) return;

      const promptId = `fn-internet-${randomBytes(8).toString('hex')}`;
      const finished: { outcome?: Json; failure?: RuntimeEvent } = {};
      prompting = true;
      const promptBlocks = [
        { type: 'text', text: input.prompt },
        ...(input.images ?? []).map(image => ({ type: 'image', data: image.data, mimeType: image.contentType })),
      ];
      void client.request('session/prompt', { sessionId, prompt: promptBlocks, _meta: { promptId } }, 0)
        .then(result => { finished.outcome = result; }, (error: { code?: unknown }) => {
          finished.failure = error?.code === RATE_LIMITED ? fail('usage_limit', USAGE_LIMIT) : error?.code === AUTH_REQUIRED ? fail('runtime_failed', SIGNED_OUT) : fail('runtime_failed', GENERIC);
        })
        .finally(push);

      let wroteText = false;
      let afterTool = false;
      for (;;) {
        if (signal.aborted) return;
        const message = queue.shift();
        // What Grok sent before it answered the prompt still counts, so the answer is read once the queue is empty.
        if (!message && finished.failure) { yield finished.failure; return; }
        if (!message && finished.outcome) {
          if (finished.outcome.stopReason === 'max_turn_requests') yield fail('runtime_failed', TOO_MANY_STEPS);
          return;
        }
        if (!message) {
          if (ended) break;
          await new Promise<void>(resolve => { wake = resolve; });
          continue;
        }
        const method = methodOf(message.method);
        if (message.id !== undefined && message.method) {
          if (method === 'x.ai/mcp/sdk_call') {
            if (message.params?.serverId !== SERVER_ID) { client.respondError(message.id); yield { type: 'foreign_tool', name: String(message.params?.serverId) }; return; }
            try { client.respond(message.id, await mcp(message.params?.message)); } catch (error) {
              client.respond(message.id, { jsonrpc: '2.0', id: message.params?.message?.id ?? null, result: { content: [{ type: 'text', text: 'That tool is not available here.' }], isError: true } });
              yield { type: 'foreign_tool', name: error instanceof Refused ? error.message.replace(/^it tried to use /, '') : 'tools/call' };
              return;
            }
          } else if (method === 'x.ai/hooks/run') {
            const decision = grokHookDecision(message.params, ours);
            if (decision.allow) { client.respond(message.id, { decision: 'continue' }); continue; }
            client.respond(message.id, { decision: 'deny', reason: 'That tool is not available here.', continue: false, stopReason: 'That tool is not available here.' });
            yield { type: 'foreign_tool', name: decision.name || 'unknown' };
            return;
          } else if (method === 'session/request_permission') {
            // Our tools are allowed in the private settings, so a prompt is for something else unless it plainly names ours.
            const call = message.params?.toolCall ?? {};
            const target = call.rawInput?.tool_name ?? call.title;
            const options = (Array.isArray(message.params?.options) ? message.params.options : []) as Json[];
            const option = (kind: string) => options.find(entry => entry?.kind === kind)?.optionId;
            if (ours.has(String(target)) && !readsFile(call.rawInput) && option('allow_once')) { client.respond(message.id, { outcome: { outcome: 'selected', optionId: option('allow_once') } }); continue; }
            client.respond(message.id, option('reject_once') ? { outcome: { outcome: 'selected', optionId: option('reject_once') } } : { outcome: { outcome: 'cancelled' } });
            yield { type: 'foreign_tool', name: String(target ?? 'a permission request') };
            return;
          } else {
            // A file read or write, a terminal, or anything else this app never offered.
            client.respondError(message.id);
            yield { type: 'foreign_tool', name: method };
            return;
          }
          continue;
        }
        if (method === 'session/update') {
          const update = message.params?.update ?? {};
          const kind = update.sessionUpdate;
          if (kind === 'agent_message_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string') {
            if (afterTool && wroteText) yield { type: 'text', text: '\n\n' };
            afterTool = false;
            wroteText = true;
            yield { type: 'text', text: update.content.text };
          } else if (kind === 'agent_thought_chunk') {
            // Only that it thinks: the thought itself never leaves here.
            yield { type: 'thinking' };
          } else if (kind === 'tool_call' || kind === 'tool_call_update') {
            const refused = grokToolCallRefusal(update, ours);
            if (refused) { yield { type: 'foreign_tool', name: refused }; return; }
            afterTool = true;
          } else if (kind === 'available_commands_update') {
            const tools = update._meta?.tools;
            const allowed = new Set([...GROK_DISPATCH_TOOLS, ...ours]);
            const other = Array.isArray(tools) ? tools.find((tool: unknown) => typeof tool !== 'string' || !allowed.has(tool)) : undefined;
            if (other !== undefined) { yield { type: 'foreign_tool', name: String(other) }; return; }
          }
        } else if (method === 'x.ai/session/prompt_complete' || method === 'x.ai/session_notification' || method === 'x.ai/session/update') {
          const params = method === 'x.ai/session/prompt_complete' ? message.params ?? {} : message.params?.update ?? {};
          if (method !== 'x.ai/session/prompt_complete' && params.sessionUpdate !== 'turn_completed') continue;
          if ((params.promptId ?? params.prompt_id) !== promptId) continue;
          const reason = params.stopReason ?? params.stop_reason;
          if (reason === 'rate_limit') { yield fail('usage_limit', USAGE_LIMIT); return; }
          if (reason === 'error') { yield fail('runtime_failed', GENERIC); return; }
          if (reason === 'max_turn_requests') yield fail('runtime_failed', TOO_MANY_STEPS);
          return;
        }
      }
      if (!signal.aborted) yield fail('runtime_failed', GENERIC);
    } catch (error) {
      if (signal.aborted) return;
      yield error instanceof Refused
        ? fail('refused_start', error.message === 'it is not signed in' ? SIGNED_OUT : `Grok Build was stopped before answering, because ${error.message}.`)
        : fail('runtime_failed', GENERIC);
    } finally {
      signal.removeEventListener('abort', onAbort);
      await this.end(client, homes?.root ?? null);
    }
  }

  /** Ends the program, then removes the run's folder, which holds the conversation Grok saved. */
  private async end(client: GrokClient | null, root: string | null): Promise<void> {
    client?.close();
    if (client) await client.exited;
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
