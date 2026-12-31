import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { AgentModel, AgentRuntime, RuntimeEvent, RuntimeStatus, TurnInput } from './agent.js';
import type { AgentCliDetector } from './agent-clis.js';
import { brokenVersionProblem, cliVersionState } from './agent-cli-versions.js';
import type { NativeSearch, NativeSearchAnswer } from './web-search.js';

export type CodexSpawn = (path: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ['pipe', 'pipe', 'ignore'] }) => ChildProcessWithoutNullStreams;

const START_TIMEOUT_MS = 20_000;
// 8 MiB allows Codex to echo an attached 3.5 MB (4.67 MB base64) image in userMessage/turn events without dropping the frame.
const MAX_LINE_CHARS = 8 * 1024 * 1024;
const SIGNED_OUT = 'Codex is not signed in. Run codex login in a terminal, then check again in Settings → Agent.';
const USAGE_LIMIT = 'Your Codex usage limit has been reached. Try again later.';
const GENERIC = 'Codex stopped unexpectedly. Try again.';

/**
 * Everything Codex has a switch for that could reach beyond our tools. `code_mode_host` is not here:
 * in 0.162.1 our tools run through it, and turning it off leaves the model with no tools at all.
 */
export const CODEX_FEATURES_OFF: readonly string[] = [
  'shell_tool', 'unified_exec', 'unified_exec_tty', 'unified_exec_zsh_fork', 'write_stdin_approval', 'shell_snapshot', 'view_image', 'sleep_tool', 'js_repl',
  'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'browser_annotation_api', 'in_app_browser', 'in_app_chat', 'in_app_dictation', 'in_app_local_automation', 'in_app_voice',
  'computer_use', 'image_generation', 'multi_agent', 'multi_agent_v2', 'plugins', 'remote_plugin', 'plugin_sharing', 'goals', 'tool_suggest', 'skill_search', 'skill_mcp_dependency_install',
  'apps', 'hooks', 'memories', 'chronicle', 'realtime_conversation', 'worktrees', 'tool_call_mcp_elicitation', 'workspace_dependencies', 'mentions_v2', 'guardian_approval',
  // 0.167.1 and then 0.172.0 turn these on by default. None has been reviewed, so each is off until it is, which leaves
  // Codex as 0.162.1 was in these respects, and one that's needed can be reviewed then. A Codex that doesn't know a name
  // ignores it, so older versions start the same with them here.
  'api_key_cyber_access_programs', 'bedrock_setup_wizard', 'cli_daybreak', 'code_mode_interrupt', 'deferred_tool_world_state', 'incremental_tools',
  'mcp_oauth_refresh_coordination', 'plugin_discovery_prefetch', 'prediction_preserve_parent_tools', 'reasoning_effort_override',
  'tui_workspace', 'untrusted_as_tool_output', 'code_mode_host_output_truncation', 'mcp_lazy_stdio_startup', 'incremental_tools_legacy',
  'incremental_tools_legacy_gcp', 'unified_image_budget', 'guardian_include_additional_context', 'retain_client_tool_outputs',
  // 0.179.0 turns these on by default; keep them explicitly off so Codex stays within the reviewed surface.
  'command_sessions_world_state', 'concurrent_reasoning_summaries', 'daemon_updates', 'external_agent_memory_import',
  'gateway_setup_wizard', 'gcp_setup_wizard', 'mcp_connection_sharing', 'mcp_shared_repl_cwd', 'model_catalog_in_context',
  'omit_skill_descriptions', 'tui_extensions_statusline', 'tui_multi_backend',
  // 0.180.0 turns these on by default; keep them explicitly off so Codex stays within the reviewed surface.
  'statsig_gates', 'incremental_exec_tools',
];

/** Features reviewed as harmless here. A feature that is on and not listed stops the session, because Codex updates itself. */
const REVIEWED_FEATURES: ReadonlySet<string> = new Set([
  'api_key_model_discovery', 'auth_elicitation', 'code_mode_host', 'compaction_image_budget', 'content_item_kinds', 'daemon_auto_start', 'enable_request_compression', 'fast_mode', 'ultrafast_mode',
  'guardian_reuse_parent_compaction', 'in_app_updates', 'instant_interrupt', 'personality', 'system_proxy_fallback', 'unbounded_connection_retries',
  // The feature list reports these as on even when config/read shows them off; shell_tool is off and daemon_auto_start/in_app_updates are already reviewed.
  'unified_exec', 'daemon_updates',
  // 0.179.0 reports these internal/TUI flags as enabled and rejects `-c features.<name>=false`; goals is off and ALLOWED_ITEMS/DECLINED enforce tool boundaries.
  'defer_async_user_messaging', 'defer_goal_tools', 'hide_model_catalog_in_context', 'model_catalog_lookup', 'pets', 'pets_creation',
]);

/**
 * How a session searches. A chat's never does. A search session's uses OpenAI's cache of pages rather than fetching them live,
 * so a page it finds can't have it send the words to an address of its own, and it holds nothing else to send.
 */
export type CodexWebSearch = 'disabled' | 'cached';
export const SEARCH_WEB_MODE: CodexWebSearch = 'cached';

const baseSettings = (webSearch: CodexWebSearch, knownFeatures?: ReadonlySet<string> | null) => {
  const featuresOff = knownFeatures && knownFeatures.size > 0
    ? CODEX_FEATURES_OFF.filter(name => knownFeatures.has(name))
    : CODEX_FEATURES_OFF;
  return [
    ...featuresOff.map(name => `features.${name}=false`),
    `web_search="${webSearch}"`, 'project_doc_max_bytes=0', 'history.persistence="none"', 'analytics.enabled=false',
  ];
};

const minimalProbeSettings = () => [
  'web_search="disabled"', 'project_doc_max_bytes=0', 'history.persistence="none"', 'analytics.enabled=false',
];

/** Item types a turn may contain. Anything else, such as a command or a file change, stops it. */
const ALLOWED_ITEMS: ReadonlySet<string> = new Set(['userMessage', 'agentMessage', 'reasoning', 'dynamicToolCall', 'plan', 'contextCompaction']);
/** A search session has no tools of ours, so it may only think, search, and answer. */
const SEARCH_ITEMS: ReadonlySet<string> = new Set(['userMessage', 'agentMessage', 'reasoning', 'webSearch', 'contextCompaction']);
const SEARCH_EFFORT = 'low';
const MAX_SEARCH_ANSWER_CHARS = 200_000;

/** Every way Codex can ask for approval or input. All are declined, and any of them stops the turn. */
const DECLINED: Record<string, unknown> = {
  'item/commandExecution/requestApproval': { decision: 'decline' },
  'item/fileChange/requestApproval': { decision: 'decline' },
  'item/permissions/requestApproval': { permissions: {}, scope: 'turn' },
  'item/tool/requestUserInput': { answers: {} },
  'mcpServer/elicitation/request': { action: 'decline', content: null, _meta: null },
  applyPatchApproval: { decision: 'denied' },
  execCommandApproval: { decision: 'denied' },
};

export const codexArguments = (serverNames: readonly string[] = [], webSearch: CodexWebSearch = 'disabled', knownFeatures?: ReadonlySet<string> | null) => ['app-server', ...[...baseSettings(webSearch, knownFeatures), ...serverNames.map(name => `mcp_servers.${name}.enabled=false`)].flatMap(setting => ['-c', setting])];

function samePath(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false;
  try { return realpathSync(a) === realpathSync(b); } catch { return a === b; }
}

/** The session-start check on Codex's own report of its configuration. Returns the problem, if there is one. */
export function checkCodexConfig(config: Record<string, unknown>, features: { name: string; stage: string; enabled: boolean }[], webSearch: CodexWebSearch = 'disabled'): string | null {
  const flags = (config.features ?? {}) as Record<string, unknown>;
  const stillOn = CODEX_FEATURES_OFF.find(name => flags[name] === true);
  if (stillOn) return `the ${stillOn} feature is still on`;
  const unreviewed = features.find(feature => feature.enabled && feature.stage !== 'removed' && !REVIEWED_FEATURES.has(feature.name));
  if (unreviewed) return `it has a feature this app has not reviewed (${unreviewed.name})`;
  const servers = Object.entries((config.mcp_servers ?? {}) as Record<string, { enabled?: unknown }>);
  if (servers.some(([, server]) => server?.enabled !== false)) return 'one of its MCP servers is still on';
  if (config.web_search !== webSearch) return webSearch === 'disabled' ? 'web search is still on' : 'its web search is not set to the cached mode this app asked for';
  if (config.project_doc_max_bytes !== 0) return 'it would read project instructions';
  if ((config.history as { persistence?: unknown } | undefined)?.persistence !== 'none') return 'it would keep its history';
  if ((config.analytics as { enabled?: unknown } | undefined)?.enabled !== false) return 'its analytics are on';
  return null;
}

/**
 * Why a web search item stops a search session, or null. Only a search, for words the request allows, as many times as it
 * allows. Opening or searching within a page stops it, and so does an action this app doesn't know.
 */
export function codexSearchRefusal(item: Record<string, any>, request: Pick<NativeSearch, 'allows'>, phase: 'started' | 'completed' = 'started'): string | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  const action = item.action;
  const topQuery = typeof item.query === 'string' && item.query.trim() ? item.query : null;
  if (action === null || action === undefined) {
    if (phase === 'completed') {
      if (!topQuery) return 'it did not report what it searched for';
      return request.allows(topQuery) ? null : 'it searched for words it was not given';
    }
    return topQuery && !request.allows(topQuery) ? 'it searched for words it was not given' : null;
  }
  if (action.type !== 'search') return 'it tried to open a page';
  const asked = [topQuery, action.query, ...(Array.isArray(action.queries) ? action.queries : [])].filter(entry => entry !== null && entry !== undefined && entry !== '');
  if (phase === 'completed' && asked.length === 0) return 'it did not report what it searched for';
  if (asked.some(entry => !request.allows(entry))) return 'it searched for words it was not given';
  return null;
}

/** A search session's answer, as the JSON its output schema asks for. Anything else is no results. */
export function codexSearchResults(text: string): unknown[] {
  if (!text || text.length > MAX_SEARCH_ANSWER_CHARS) return [];
  const json = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const results = (JSON.parse(json) as { results?: unknown }).results;
    return Array.isArray(results) ? results : [];
  } catch { return []; }
}

/** The session-start check on the thread Codex actually started. */
export function checkCodexThread(result: Record<string, any>, cwd: string): string | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (result.approvalPolicy !== 'untrusted') return 'it is not asking before acting';
  if (result.sandbox?.type !== 'readOnly' || result.sandbox?.networkAccess !== false) return 'it is not in a read-only sandbox without network access';
  if (result.instructionSources?.length) return 'it loaded instructions from a file';
  if (result.thread?.ephemeral !== true || result.thread?.path !== null) return 'it would save the conversation';
  if (!samePath(result.cwd, cwd)) return 'it is not in the empty working folder';
  return null;
}

class Refused extends Error {}

const EFFORT = 'medium';
const PLAN_TIMEOUT_MS = 3_000;

/**
 * The model "Default" runs: the one Codex's own settings name, when this copy of Codex lists it, or else the one it lists
 * as its default. It's always sent by name, because a setting can name a model only a newer Codex knows, and left to
 * itself Codex would use that and fail every answer.
 */
export function codexDefaultModel(rows: readonly Record<string, unknown>[], configured: unknown): string | null {
  const listed = rows.filter(row => row.hidden !== true && typeof row.model === 'string');
  if (typeof configured === 'string' && listed.some(row => row.model === configured)) return configured;
  const marked = listed.find(row => row.isDefault === true);
  return marked ? String(marked.model) : null;
}

/** A small JSON-RPC client over the program's stdin and stdout. */
class CodexClient {
  private next = 1;
  private readonly waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  closed = false;

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly onMessage: (message: Record<string, any>) => void, private readonly onExit: () => void) { // eslint-disable-line @typescript-eslint/no-explicit-any
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      if (line.length > MAX_LINE_CHARS) return;
      let message: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      try { message = JSON.parse(line); } catch { return; }
      if (message.id !== undefined && !message.method) {
        const pending = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) pending?.reject(new Error('Codex refused a request.'));
        else pending?.resolve(message.result);
      } else this.onMessage(message);
    });
    const ended = () => {
      this.closed = true;
      for (const pending of this.waiting.values()) pending.reject(new Error('Codex stopped.'));
      this.waiting.clear();
      this.onExit();
    };
    child.once('error', ended);
    child.once('exit', ended);
    child.stdin.on('error', () => {});
  }

  private write(message: unknown): void {
    if (!this.closed) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method: string, params: unknown, timeoutMs = START_TIMEOUT_MS): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return new Promise((resolve, reject) => {
      if (this.closed) { reject(new Error('Codex stopped.')); return; }
      const id = this.next++;
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error('Codex did not answer in time.')); }, timeoutMs);
      this.waiting.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void { this.write({ method, params }); }
  respond(id: unknown, result: unknown): void { this.write({ id, result }); }
  respondError(id: unknown): void { this.write({ id, error: { code: -32601, message: 'Not available.' } }); }
  close(): void { this.closed = true; this.child.kill(); }
}

function failureOf(error: Record<string, unknown> | null | undefined): RuntimeEvent {
  const info = error?.codexErrorInfo;
  if (info === 'usageLimitExceeded' || info === 'rateLimitExceeded') return { type: 'failed', code: 'usage_limit', message: USAGE_LIMIT };
  return { type: 'failed', code: 'runtime_failed', message: info === 'unauthorized' ? SIGNED_OUT : GENERIC };
}

/** Runs the person's own signed-in Codex over its app server, with our tools as dynamic tools. */
export class CodexRuntime implements AgentRuntime {
  readonly id = 'codex';
  readonly name = 'Codex';
  private readonly detector: Pick<AgentCliDetector, 'status' | 'launch'> & { refresh?(force?: boolean): Promise<Awaited<ReturnType<AgentCliDetector['status']>>> };
  private readonly workDirectory: string;
  private readonly version: string;
  private readonly spawn: CodexSpawn;
  /** Read along with the models, because the sign-in check can't see it. */
  private plan: string | null = null;
  /** The efforts and image support each model takes, because not all of them share the same capabilities. */
  private readonly efforts = new Map<string, { supported: string[]; standard: string; imageSupported: boolean }>();
  private defaultModel: string | null = null;
  /** Feature names supported by the installed Codex binary, populated only if a newer Codex rejects a retired `-c features.<name>=false` flag. */
  private knownFeatures: { path: string; stamp: string; names: ReadonlySet<string> } | null = null;

  constructor(options: { detector: Pick<AgentCliDetector, 'status' | 'launch'> & { refresh?(force?: boolean): Promise<Awaited<ReturnType<AgentCliDetector['status']>>> }; workDirectory: string; appVersion?: string; spawn?: CodexSpawn }) {
    this.detector = options.detector;
    this.workDirectory = options.workDirectory;
    this.version = options.appVersion ?? 'dev';
    this.spawn = options.spawn ?? nodeSpawn as unknown as CodexSpawn;
  }

  async status(): Promise<RuntimeStatus> {
    return this.readStatus(false);
  }

  async refreshStatus(): Promise<RuntimeStatus> {
    return this.readStatus(true);
  }

  private async readStatus(force: boolean): Promise<RuntimeStatus> {
    const report = force && this.detector.refresh ? await this.detector.refresh(true) : await this.detector.status();
    const cli = report.items.find(item => item.id === 'codex');
    const version = cli?.version ?? null;
    const known = cliVersionState('codex', version);
    const problem = !cli?.installed ? 'Codex is not installed. Set it up in Settings → Agent.'
      : process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(cli.path ?? '') ? 'This copy of Codex was installed through npm, which the agent cannot start.'
        : cli.problem ? 'Codex could not be run. Check it in Settings → Agent.'
          : known.broken && version ? brokenVersionProblem('Codex', version, known.broken)
          : cli.signedIn === false ? SIGNED_OUT
            : cli.signedIn === null ? 'Could not read whether Codex is signed in. Check it in Settings → Agent.'
              // Codex has no spending limit to set, so a key could run up a bill.
              : cli.method === 'apiKey' ? 'Codex is signed in with an API key, and the agent only runs Codex on a ChatGPT plan, because Codex has no spending limit to set.' : null;
    return {
      id: this.id, name: this.name, provider: 'OpenAI', dataUrl: 'https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance',
      ready: !problem, version, method: cli?.method ?? null, plan: cli?.plan ?? this.plan,
      versionChecked: known.checked, problem,
    };
  }

  private binaryStamp(path: string): string {
    try {
      const info = statSync(path);
      return `${info.mtimeMs}:${info.size}`;
    } catch { return ''; }
  }

  private featuresFor(path: string): ReadonlySet<string> | null {
    if (!this.knownFeatures || this.knownFeatures.path !== path) return null;
    const stamp = this.binaryStamp(path);
    return stamp === this.knownFeatures.stamp ? this.knownFeatures.names : null;
  }

  private open(launch: { path: string; environment: NodeJS.ProcessEnv }, serverNames: readonly string[], onMessage: (message: Record<string, any>) => void, onExit: () => void, webSearch: CodexWebSearch = 'disabled', args?: readonly string[]): CodexClient { // eslint-disable-line @typescript-eslint/no-explicit-any
    const child = this.spawn(launch.path, [...(args ?? codexArguments(serverNames, webSearch, this.featuresFor(launch.path)))], { cwd: this.workDirectory, env: launch.environment, stdio: ['pipe', 'pipe', 'ignore'] });
    return new CodexClient(child, onMessage, onExit);
  }

  private async initialize(client: CodexClient): Promise<void> {
    await client.request('initialize', { clientInfo: { name: 'fn_internet', title: 'fn internet', version: this.version }, capabilities: { experimentalApi: true, requestAttestation: false } });
    client.notify('initialized', {});
  }

  /**
   * MCP servers can only be turned off by name, and an empty list does not remove them. So the first
   * start reads their names, and only the second, with each one off, is used. Neither starts them.
   * Newer Codex releases (such as 0.180.0) also reject `-c features.<name>=false` for retired flags; if
   * the initial start exits before `initialize`, a read-only probe reads the binary's feature catalog
   * and MCP server names without starting a thread so only supported off-flags are passed.
   */
  private async listExperimentalFeatures(client: CodexClient): Promise<{ name: string; stage: string; enabled: boolean }[]> {
    const all: { name: string; stage: string; enabled: boolean }[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const response = await client.request('experimentalFeature/list', { limit: 500, ...(cursor ? { cursor } : {}) });
      const rows = Array.isArray(response?.data) ? response.data : [];
      for (const row of rows) {
        if (row && typeof row === 'object') {
          const rec = row as Record<string, unknown>;
          if (typeof rec.name === 'string') {
            all.push({
              name: rec.name,
              stage: typeof rec.stage === 'string' ? rec.stage : '',
              enabled: Boolean(rec.enabled),
            });
          }
        }
      }
      cursor = typeof response?.nextCursor === 'string' && response.nextCursor ? response.nextCursor : null;
      if (!cursor) return all;
    }
    throw new Refused('its feature list was too long to verify');
  }

  private requiresStructuredResults(version: string | null): boolean {
    if (!version) return false;
    const match = /^(\d+)\.(\d+)/.exec(version.trim());
    if (!match) return false;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    return major > 0 || minor >= 180;
  }

  private extractMcpServerNames(config: Record<string, unknown> | undefined): string[] {
    const names = Object.keys((config?.mcp_servers ?? {}) as Record<string, unknown>);
    // A name with other characters could not be written as a setting, so it could not be turned off.
    if (names.some(name => !/^[A-Za-z0-9_-]{1,128}$/.test(name))) throw new Refused('it has an MCP server whose name cannot be turned off');
    return names;
  }

  private async serverNames(launch: { path: string; environment: NodeJS.ProcessEnv }): Promise<string[]> {
    const primary = this.open(launch, [], () => {}, () => {});
    let initialized = false;
    try {
      await this.initialize(primary);
      initialized = true;
      const { config } = await primary.request('config/read', { cwd: this.workDirectory });
      return this.extractMcpServerNames(config);
    } catch (error) {
      if (error instanceof Refused || initialized) throw error;
      const reason = error instanceof Error ? error.message : '';
      if (/timed out|did not answer in time/i.test(reason)) throw error;
      primary.close();
      // Retry once with minimal read-only settings when the binary rejected a retired `-c features.*` flag on startup.
      const probeArgs = ['app-server', ...minimalProbeSettings().flatMap(setting => ['-c', setting])];
      const probe = this.open(launch, [], () => {}, () => {}, 'disabled', probeArgs);
      try {
        await this.initialize(probe);
        const { config } = await probe.request('config/read', { cwd: this.workDirectory });
        const features = await this.listExperimentalFeatures(probe);
        const namesFound = new Set<string>();
        for (const entry of features) {
          if (typeof entry.name === 'string' && entry.name) namesFound.add(entry.name);
        }
        if (namesFound.size > 0) {
          this.knownFeatures = { path: launch.path, stamp: this.binaryStamp(launch.path), names: namesFound };
        }
        return this.extractMcpServerNames(config);
      } finally { probe.close(); }
    } finally { primary.close(); }
  }

  /** Asks the app server what this login can run. It starts no thread, so no model is asked anything. */
  async models(): Promise<AgentModel[]> {
    const launch = this.detector.launch('codex');
    if (!launch) return [];
    const client = this.open(launch, await this.serverNames(launch), () => {}, () => {});
    try {
      await this.initialize(client);
      const rows = await this.listModels(client);
      // Only the plan's name, never the account's address. It's a nicety, so it can't hold up the list.
      const account = await client.request('account/read', { refreshToken: false }, PLAN_TIMEOUT_MS).catch(() => null);
      const plan = account?.account?.planType;
      if (typeof plan === 'string' && /^[a-z0-9_]{1,40}$/.test(plan) && plan !== 'unknown') this.plan = plan;
      return rows.filter(row => row.hidden !== true).map(row => ({ id: String(row.model), name: String(row.displayName), description: typeof row.description === 'string' && row.description ? row.description : null, isDefault: row.model === this.defaultModel }));
    } finally { client.close(); }
  }

  /** What this login can run, the efforts each takes, and which one "Default" means, read on a client already started. */
  private async listModels(client: CodexClient): Promise<Record<string, any>[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const { config } = await client.request('config/read', { cwd: this.workDirectory });
    const { data } = await client.request('model/list', { limit: 50, includeHidden: false });
    const rows = (Array.isArray(data) ? data : []) as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    this.defaultModel = codexDefaultModel(rows, config?.model);
    for (const row of rows) {
      const modalities = Array.isArray(row.inputModalities) ? row.inputModalities : null;
      this.efforts.set(String(row.model), {
        supported: (Array.isArray(row.supportedReasoningEfforts) ? row.supportedReasoningEfforts : []).map((entry: { reasoningEffort?: unknown }) => String(entry?.reasoningEffort ?? entry)),
        standard: String(row.defaultReasoningEffort ?? EFFORT),
        imageSupported: modalities === null || modalities.includes('image'),
      });
    }
    return rows;
  }

  private effort(model: string | null | undefined, wanted = EFFORT): string {
    const asked = model ?? this.defaultModel;
    const known = asked ? this.efforts.get(asked) : undefined;
    return known && !known.supported.includes(wanted) ? known.standard : wanted;
  }

  /**
   * One web search in a session of its own: the same settings and checks as a chat, except that web search is on in its
   * cached mode, and it has no tools of ours. Its only input is the words. Every search it reports has to be for those
   * words, it may not open a page, and any other kind of step, or any request for approval, stops it.
   */
  async search(request: NativeSearch, signal: AbortSignal): Promise<NativeSearchAnswer> {
    const launch = this.detector.launch('codex');
    if (!launch) throw new Error('Codex could not be found.');
    const queue: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    let wake: (() => void) | null = null;
    let ended = false;
    const push = () => { wake?.(); wake = null; };
    let client: CodexClient | null = null;
    const onAbort = () => { ended = true; client?.close(); push(); };
    signal.addEventListener('abort', onAbort, { once: true });
    const stopped = (why: string) => new Refused(`Codex's search was stopped, because ${why}.`);
    try {
      if (signal.aborted) throw new Error('Stopped.');
      const cliStatus = await this.refreshStatus();
      if (!cliStatus.ready) throw new Refused(cliStatus.problem ?? GENERIC);
      const strictProvenance = this.requiresStructuredResults(cliStatus.version);
      const names = await this.serverNames(launch);
      if (signal.aborted) throw new Error('Stopped.');
      client = this.open(launch, names, message => { queue.push(message); push(); }, () => { ended = true; push(); }, SEARCH_WEB_MODE);
      await this.initialize(client);
      const { config } = await client.request('config/read', { cwd: this.workDirectory });
      const features = await this.listExperimentalFeatures(client);
      const configProblem = checkCodexConfig(config ?? {}, features, SEARCH_WEB_MODE);
      if (configProblem) throw new Refused(`Codex's search was stopped before it ran, because ${configProblem}.`);
      const accountInfo = await client.request('account/read', { refreshToken: false }, PLAN_TIMEOUT_MS).catch(() => null);
      if (accountInfo?.account?.type === 'apiKey') {
        throw new Refused('Codex is signed in with an API key, and the agent only runs Codex on a ChatGPT plan, because Codex has no spending limit to set.');
      }
      await this.listModels(client);
      const model = this.defaultModel;
      const thread = await client.request('thread/start', { cwd: this.workDirectory, sandbox: 'read-only', approvalPolicy: 'untrusted', ephemeral: true, developerInstructions: request.system, ...(model ? { model } : {}) });
      const threadProblem = checkCodexThread(thread ?? {}, this.workDirectory);
      if (threadProblem) throw new Refused(`Codex's search was stopped before it ran, because ${threadProblem}.`);
      const threadId = thread.thread.id as string;
      const servers = await client.request('mcpServerStatus/list', { threadId, limit: 100 });
      if ((servers?.data ?? []).some((server: { runtimeStatus?: unknown }) => server.runtimeStatus !== 'disabled')) throw new Refused('Codex\'s search was stopped before it ran, because one of its MCP servers is running.');
      await client.request('turn/start', { threadId, input: [{ type: 'text', text: request.prompt, text_elements: [] }], effort: this.effort(model, SEARCH_EFFORT), outputSchema: request.schema });

      const searches = new Set<string>();
      let answer = '';
      let toolResults: unknown[] = [];
      let sawStructuredResults = false;
      let searched = false;
      for (;;) {
        const message = queue.shift();
        if (!message) {
          if (ended) break;
          await new Promise<void>(resolve => { wake = resolve; });
          continue;
        }
        if (signal.aborted) break;
        if (message.id !== undefined && message.method) {
          // It has no tools of ours, so any request, for a tool or for approval, is something it shouldn't be doing.
          if (message.method === 'item/tool/call') client.respond(message.id, { success: false, contentItems: [{ type: 'inputText', text: 'That tool is not available here.' }] });
          else if (Object.hasOwn(DECLINED, message.method)) client.respond(message.id, DECLINED[message.method]);
          else client.respondError(message.id);
          throw stopped('it asked to do something other than search');
        }
        const { method, params } = message;
        if (method === 'item/started' || method === 'item/completed') {
          const item = params?.item ?? {};
          if (!SEARCH_ITEMS.has(item.type)) throw stopped(`it tried to use ${String(item.tool ?? item.type)}`);
          if (item.type === 'webSearch') {
            const phase = method === 'item/completed' ? 'completed' : 'started';
            const problem = codexSearchRefusal(item, request, phase);
            if (problem) throw stopped(problem);
            searches.add(String(item.id));
            if (searches.size > request.maxSearches) throw stopped('it searched more than once');
            if (method === 'item/completed') {
              searched = true;
              if ('results' in item && item.results !== undefined && item.results !== null) {
                if (!Array.isArray(item.results)) throw stopped('it returned invalid search results');
                sawStructuredResults = true;
                toolResults = item.results.filter(
                  (entry: unknown) => Boolean(entry && typeof entry === 'object' && typeof (entry as { url?: unknown }).url === 'string'),
                );
                // When Codex returns structured results directly on the webSearch item (0.180.0+),
                // stop right away so results come strictly from the search tool (even when empty) and never from assistant text.
                break;
              }
              if (strictProvenance) {
                // Codex 0.180.0+ must return structured results directly; null or omitted results never fall back to assistant JSON.
                sawStructuredResults = true;
                toolResults = [];
                break;
              }
            }
          }
          if (item.type === 'agentMessage' && method === 'item/completed' && typeof item.text === 'string') answer = item.text;
        } else if (method === 'error' && !params?.willRetry) {
          throw new Refused((failureOf(params?.error) as { message: string }).message);
        } else if (method === 'turn/completed') {
          const { status: turnStatus, error } = params?.turn ?? {};
          if (turnStatus === 'failed') throw new Refused((failureOf(error) as { message: string }).message);
          break;
        }
      }
      if (signal.aborted) throw new Error('Codex did not finish searching in time.');
      if (!searched) throw new Error('Codex did not search the web. Try asking again.');
      const results = sawStructuredResults ? toolResults : codexSearchResults(answer);
      return { results, cost: 'No charge per search. It uses some of your ChatGPT plan\'s Codex usage.' };
    } catch (error) {
      if (error instanceof Refused) throw new Error(error.message);
      if (error instanceof Error && error.message.startsWith('Codex did not')) throw error;
      throw new Error(signal.aborted ? 'Codex did not finish searching in time.' : 'Codex could not search the web just now. Try again.');
    } finally {
      signal.removeEventListener('abort', onAbort);
      client?.close();
    }
  }

  async *turn(input: TurnInput, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    const launch = this.detector.launch('codex');
    if (!launch) { yield { type: 'failed', code: 'refused_start', message: 'Codex could not be found.' }; return; }
    const queue: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    let wake: (() => void) | null = null;
    let ended = false;
    const push = () => { wake?.(); wake = null; };
    let client: CodexClient | null = null;
    let threadId: string | null = null;
    let turnId: string | null = null;
    const onAbort = () => {
      if (threadId && turnId) client?.request('turn/interrupt', { threadId, turnId }, 500).catch(() => {});
      setTimeout(() => client?.close(), 300).unref();
      ended = true;
      push();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) return;
    try {
      const names = await this.serverNames(launch);
      if (signal.aborted) return;
      client = this.open(launch, names, message => { queue.push(message); push(); }, () => { ended = true; push(); });
      await this.initialize(client);
      const accountPromise = client.request('account/read', { refreshToken: false }, 250).catch(() => null);
      const { config } = await client.request('config/read', { cwd: this.workDirectory });
      const features = await this.listExperimentalFeatures(client);
      const configProblem = checkCodexConfig(config ?? {}, features);
      if (configProblem) throw new Refused(configProblem);
      const accountInfo = await accountPromise;
      if (accountInfo?.account?.type === 'apiKey') {
        throw new Refused('Codex is signed in with an API key, and the agent only runs Codex on a ChatGPT plan, because Codex has no spending limit to set.');
      }
      if (!input.model || !this.efforts.has(input.model)) await this.listModels(client);
      const model = input.model || this.defaultModel;
      if (input.images?.length) {
        const capabilities = model ? this.efforts.get(model) : undefined;
        if (capabilities && !capabilities.imageSupported) throw new Refused('the selected model does not support image attachments');
      }
      const thread = await client.request('thread/start', {
        cwd: this.workDirectory, sandbox: 'read-only', approvalPolicy: 'untrusted', ephemeral: true, developerInstructions: input.system,
        ...(model ? { model } : {}),
        dynamicTools: input.tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.jsonSchema })),
      });
      const threadProblem = checkCodexThread(thread ?? {}, this.workDirectory);
      if (threadProblem) throw new Refused(threadProblem);
      threadId = thread.thread.id as string;
      const servers = await client.request('mcpServerStatus/list', { threadId, limit: 100 });
      if ((servers?.data ?? []).some((server: { runtimeStatus?: unknown }) => server.runtimeStatus !== 'disabled')) throw new Refused('one of its MCP servers is running');
      const turnItems = [
        { type: 'text', text: input.prompt, text_elements: [] },
        ...(input.images ?? []).map(image => ({ type: 'image', url: `data:${image.contentType};base64,${image.data}` })),
      ];
      const started = await client.request('turn/start', { threadId, input: turnItems, effort: this.effort(model) });
      turnId = started?.turn?.id ?? null;

      const ours = new Set(input.tools.map(tool => tool.name));
      let wroteText = false;
      let retries = 0;
      for (;;) {
        const message = queue.shift();
        if (!message) {
          if (ended) break;
          await new Promise<void>(resolve => { wake = resolve; });
          continue;
        }
        if (signal.aborted) return;
        if (message.id !== undefined && message.method) {
          if (message.method === 'item/tool/call') {
            const { tool, namespace, arguments: args } = message.params ?? {};
            if (namespace || !ours.has(tool)) {
              client.respond(message.id, { success: false, contentItems: [{ type: 'inputText', text: 'That tool is not available here.' }] });
              yield { type: 'foreign_tool', name: String(tool) };
              return;
            }
            const result = await input.callTool(tool, args) as { status?: unknown };
            client.respond(message.id, { success: result?.status === 'ok' || result?.status === 'pending', contentItems: [{ type: 'inputText', text: JSON.stringify(result) }] });
          } else if (Object.hasOwn(DECLINED, message.method)) {
            client.respond(message.id, DECLINED[message.method]);
            yield { type: 'foreign_tool', name: message.method };
            return;
          } else client.respondError(message.id);
          continue;
        }
        const { method, params } = message;
        if (method === 'item/agentMessage/delta') {
          wroteText = true;
          yield { type: 'text', text: String(params?.delta ?? '') };
        } else if (method === 'item/started') {
          const item = params?.item ?? {};
          if (!ALLOWED_ITEMS.has(item.type) || (item.type === 'dynamicToolCall' && !ours.has(item.tool))) {
            yield { type: 'foreign_tool', name: String(item.tool ?? item.type) };
            return;
          }
          if (item.type === 'agentMessage' && wroteText) { wroteText = false; yield { type: 'text', text: '\n\n' }; }
          if (item.type === 'reasoning') yield { type: 'thinking' };
        } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryPartAdded') {
          // Only that it reasons: what it reasons never leaves here.
          yield { type: 'thinking' };
        } else if (method === 'thread/tokenUsage/updated') {
          // A thread is this one answer, so its total is the answer's.
          const total = params?.tokenUsage?.total;
          if (total && typeof total === 'object') yield { type: 'usage', inputTokens: total.inputTokens, outputTokens: total.outputTokens };
        } else if (method === 'error' && params?.willRetry) {
          retries += 1;
          yield { type: 'retrying', attempt: retries };
        } else if (method === 'error') {
          yield failureOf(params?.error);
          return;
        } else if (method === 'turn/completed') {
          const { status, error } = params?.turn ?? {};
          if (status === 'failed') yield failureOf(error);
          return;
        }
      }
      if (!signal.aborted) yield { type: 'failed', code: 'runtime_failed', message: GENERIC };
    } catch (error) {
      if (signal.aborted) return;
      yield error instanceof Refused
        ? { type: 'failed', code: 'refused_start', message: `Codex was stopped before answering, because ${error.message}.` }
        : { type: 'failed', code: 'runtime_failed', message: GENERIC };
    } finally {
      signal.removeEventListener('abort', onAbort);
      client?.close();
    }
  }
}
