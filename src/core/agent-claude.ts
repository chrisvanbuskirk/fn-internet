import { realpathSync } from 'node:fs';
import type { Options, SDKSystemMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentModel, AgentRuntime, RuntimeEvent, RuntimeStatus, TurnInput } from './agent.js';
import type { TurnImage } from './types.js';
import type { AgentCliDetector } from './agent-clis.js';
import { brokenVersionProblem, cliVersionState } from './agent-cli-versions.js';
import type { NativeSearch, NativeSearchAnswer } from './web-search.js';

type Sdk = Pick<typeof import('@anthropic-ai/claude-agent-sdk'), 'query' | 'tool' | 'createSdkMcpServer'>;

const SERVER = 'fn-internet';
const LIST_MODELS_MS = 15_000;
const MAX_MODEL_TURNS = 16;
const API_KEY_BUDGET_USD = 0.5;
/** The one built-in tool a search session has. WebFetch stays off, because it would fetch from this computer, outside the app's address checks. */
export const SEARCH_TOOL = 'WebSearch';
// A refused search, such as one with a word added, gets a turn to try again with the right words.
const SEARCH_MODEL_TURNS = 3;
const SEARCH_BUDGET_USD = 0.25;
const SEARCH_HITS_READ = 50;
const SEARCH_NOTES_READ = 24_000;

const STOPPED: Record<string, string> = {
  error_max_turns: 'The agent used too many steps and was stopped.',
  error_max_budget_usd: `This question reached the $${API_KEY_BUDGET_USD.toFixed(2)} limit for API key use and was stopped.`,
};
const SIGNED_OUT = 'Claude Code is not signed in. Run claude auth login in a terminal or add an Anthropic API key in Settings → Agent, then check again.';
const USAGE_LIMIT = 'Your Claude usage limit has been reached. Try again later.';
const GENERIC = 'Claude Code stopped unexpectedly. Try again.';
const SEARCH_FAILED = 'Claude could not search the web just now. Try again.';

export const claudeToolName = (name: string) => `mcp__${SERVER}__${name}`;

/** Every model call's tokens in one answer, cached reads included, or nothing when Claude Code didn't count them. */
export function claudeUsage(models: unknown): { inputTokens: number; outputTokens: number } | null {
  if (!models || typeof models !== 'object') return null;
  let inputTokens = 0;
  let outputTokens = 0;
  let counted = false;
  for (const entry of Object.values(models as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const { inputTokens: input, outputTokens: output, cacheReadInputTokens: read, cacheCreationInputTokens: written } = entry as Record<string, unknown>;
    const whole = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);
    if (typeof input !== 'number' && typeof output !== 'number') continue;
    inputTokens += whole(input) + whole(read) + whole(written);
    outputTokens += whole(output);
    counted = true;
  }
  return counted ? { inputTokens, outputTokens } : null;
}

function samePath(a: string, b: string): boolean {
  try { return realpathSync(a) === realpathSync(b); } catch { return a === b; }
}

/**
 * The session-start check. Claude Code reports what is really in force, which can differ from what
 * was asked for after an update or under a managed policy. Returns the problem, if there is one.
 */
export function checkSessionStart(init: Pick<SDKSystemMessage, 'tools' | 'mcp_servers' | 'permissionMode' | 'apiKeySource' | 'plugins' | 'cwd'>, expected: { tools: string[]; apiKey: boolean; cwd: string; servers?: readonly string[] }): string | null {
  const allowed = new Set(expected.tools);
  const other = init.tools.filter(tool => !allowed.has(tool));
  if (other.length) return `it has tools this app did not give it (${other.slice(0, 5).join(', ')})`;
  const servers = new Set(expected.servers ?? [SERVER]);
  if (init.mcp_servers.some(server => !servers.has(server.name))) return servers.size ? 'it loaded another MCP server' : 'it loaded an MCP server';
  // Claude Code lists its own built-in plugins here. Anything they add would show up in the tool check.
  if (init.plugins.some(plugin => plugin.path !== 'builtin')) return 'it loaded a plugin';
  if (init.permissionMode !== 'dontAsk') return 'it is not using the required permission mode';
  if (init.apiKeySource !== 'none' && !expected.apiKey) return 'it is using an API key that was not reported at sign-in';
  if (!samePath(init.cwd, expected.cwd)) return 'it is not in the empty working folder';
  return null;
}

/**
 * The search session's start check. It has web search and nothing else: no MCP server, not even ours, no plugin, and no
 * other built-in tool. Everything else is the same as a chat's. Returns the problem, if there is one.
 */
export function checkSearchSessionStart(init: Pick<SDKSystemMessage, 'tools' | 'mcp_servers' | 'permissionMode' | 'apiKeySource' | 'plugins' | 'cwd'>, expected: { apiKey: boolean; cwd: string }): string | null {
  const problem = checkSessionStart(init, { tools: [SEARCH_TOOL], apiKey: expected.apiKey, cwd: expected.cwd, servers: [] });
  if (problem) return problem;
  if (!init.tools.includes(SEARCH_TOOL)) return 'web search is not available to it';
  return null;
}

/**
 * Why a search session can't run this tool call, or null. Only web search, only as many times as the request allows,
 * and only for words it was given: the domains a search is limited to are words too, so they aren't taken.
 */
export function searchToolRefusal(name: string, input: unknown, request: Pick<NativeSearch, 'allows' | 'maxSearches'>, searches: number): string | null {
  if (name !== SEARCH_TOOL) return 'That tool is not available here.';
  if (searches >= request.maxSearches) return 'That is enough searches.';
  const fields = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (Object.keys(fields).some(key => key !== 'query')) return 'Search with the words alone, and no domains.';
  if (typeof fields.query !== 'string' || !request.allows(fields.query)) return 'Search only for the words you were given, exactly, with none added.';
  return null;
}

/** The hits in WebSearch's own output, as plain entries for the core to check and bound. */
export function webSearchHits(output: unknown): unknown[] {
  const results = output && typeof output === 'object' ? (output as { results?: unknown }).results : undefined;
  if (!Array.isArray(results)) return [];
  const hits: unknown[] = [];
  for (const entry of results.slice(0, SEARCH_HITS_READ)) {
    const content = entry && typeof entry === 'object' ? (entry as { content?: unknown }).content : undefined;
    if (Array.isArray(content)) hits.push(...content.slice(0, SEARCH_HITS_READ - hits.length));
    if (hits.length >= SEARCH_HITS_READ) break;
  }
  return hits;
}

/**
 * What WebSearch wrote about the pages it found, from the same output. Anthropic sends a page's text encrypted, so Claude
 * Code hands over titles and addresses, and these notes are all that says what the pages hold. Its errors aren't notes.
 */
export function webSearchNotes(output: unknown): string {
  const results = output && typeof output === 'object' ? (output as { results?: unknown }).results : undefined;
  if (!Array.isArray(results)) return '';
  return results.slice(0, SEARCH_HITS_READ)
    .filter((entry): entry is string => typeof entry === 'string' && !/^\s*web search error/i.test(entry))
    .map(entry => entry.slice(0, SEARCH_NOTES_READ).trim()).filter(Boolean)
    .join('\n\n').slice(0, SEARCH_NOTES_READ);
}

/**
 * Builds the prompt handed to the Claude Agent SDK. Plain turns stay a string; turns with explicit user-attached
 * images stream one Anthropic user message carrying base64 image blocks with no filesystem or tool changes.
 */
function claudePrompt(prompt: string, images?: readonly TurnImage[]): string | AsyncIterable<SDKUserMessage> {
  if (!images?.length) return prompt;
  return (async function* (): AsyncGenerator<SDKUserMessage> {
    yield {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          ...images.map(image => ({
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: image.contentType, data: image.data },
          })),
        ],
      },
    };
  })();
}

class SearchStopped extends Error {}

/** Runs the person's own signed-in Claude Code with its built-in tools off and only our tools on. */
export class ClaudeCodeRuntime implements AgentRuntime {
  readonly id = 'claude-code';
  // The agent itself may not be called Claude Code, though the app can say that it runs it.
  readonly name = 'Claude';
  private readonly detector: Pick<AgentCliDetector, 'status' | 'launch'> & { refresh?(force?: boolean): Promise<Awaited<ReturnType<AgentCliDetector['status']>>> };
  private readonly workDirectory: string;
  private readonly version: string;
  private readonly sdk: Sdk | undefined;
  private readonly listModelsMs: number;
  private readonly apiKey: () => string | undefined;
  private readonly apiKeyLocked: () => boolean;

  constructor(options: { detector: Pick<AgentCliDetector, 'status' | 'launch'> & { refresh?(force?: boolean): Promise<Awaited<ReturnType<AgentCliDetector['status']>>> }; workDirectory: string; appVersion?: string; sdk?: Sdk; listModelsMs?: number; apiKey?: () => string | undefined; apiKeyLocked?: () => boolean }) {
    this.listModelsMs = options.listModelsMs ?? LIST_MODELS_MS;
    this.detector = options.detector;
    this.workDirectory = options.workDirectory;
    this.version = options.appVersion ?? 'dev';
    this.sdk = options.sdk;
    this.apiKey = options.apiKey ?? (() => undefined);
    this.apiKeyLocked = options.apiKeyLocked ?? (() => false);
  }

  private savedApiKey(): string | undefined {
    try { return this.apiKey(); } catch { return undefined; }
  }

  waitsForKeys(): boolean {
    return this.apiKeyLocked();
  }

  async status(): Promise<RuntimeStatus> {
    return this.readStatus(false);
  }

  async refreshStatus(): Promise<RuntimeStatus> {
    return this.readStatus(true);
  }

  private async readStatus(force: boolean): Promise<RuntimeStatus> {
    const report = force && this.detector.refresh ? await this.detector.refresh(true) : await this.detector.status();
    const cli = report.items.find(item => item.id === 'claude');
    const version = cli?.version ?? null;
    const known = cliVersionState('claude', version);
    const savedKey = Boolean(this.savedApiKey());
    const problem = !cli?.installed ? 'Claude Code is not installed. Set it up in Settings → Agent.'
      : process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(cli.path ?? '') ? 'This copy of Claude Code was installed through npm, which the agent cannot start. Use the native installer.'
        : cli.problem ? 'Claude Code could not be run. Check it in Settings → Agent.'
          : known.broken && version ? brokenVersionProblem('Claude Code', version, known.broken)
          : savedKey ? null
          // Its own sign-in still works for a person's question. Without one, what's missing is the key, not a sign-in.
          : this.apiKeyLocked() && cli.signedIn !== true ? "Your saved Anthropic API key is locked, or waiting for someone to approve this computer's credential store prompt. It works again as soon as saved keys open."
          : cli.signedIn === false ? SIGNED_OUT
            : cli.signedIn === null ? 'Could not read whether Claude Code is signed in. Check it in Settings → Agent.' : null;
    return {
      id: this.id, name: this.name, provider: 'Anthropic', dataUrl: 'https://code.claude.com/docs/en/data-usage',
      ready: !problem, version,
      method: savedKey ? 'apiKey' : (cli?.method ?? null),
      plan: savedKey ? null : (cli?.plan ?? null),
      versionChecked: known.checked, problem,
    };
  }

  /** The exact settings for a session. Every one of them is a safety requirement in the agent plan. */
  private options(input: TurnInput, sdk: Sdk, launch: { path: string; environment: NodeJS.ProcessEnv }, apiKey: boolean, abortController: AbortController, onForeign: (name: string) => void, savedKey?: string): Options {
    const ours = new Set(input.tools.map(tool => claudeToolName(tool.name)));
    return {
      abortController,
      pathToClaudeCodeExecutable: launch.path,
      cwd: this.workDirectory,
      env: { ...launch.environment, ...(savedKey ? { ANTHROPIC_API_KEY: savedKey } : {}), ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_AGENT_SDK_CLIENT_APP: `fn-internet/${this.version}` },
      tools: [],
      allowedTools: [...ours],
      strictMcpConfig: true,
      settingSources: [],
      persistSession: false,
      permissionMode: 'dontAsk',
      permissionPrompts: 'none',
      includePartialMessages: true,
      maxTurns: input.maxTurns ?? MAX_MODEL_TURNS,
      ...(input.model ? { model: input.model } : {}),
      ...(apiKey ? { maxBudgetUsd: API_KEY_BUDGET_USD } : {}),
      systemPrompt: input.system,
      mcpServers: {
        [SERVER]: sdk.createSdkMcpServer({
          name: SERVER, version: '1.0.0',
          // The gate checks every call again, so a field the model adds cannot reach an operation.
          tools: input.tools.map(tool => sdk.tool(tool.name, tool.description, (tool.inputSchema as unknown as { shape: Parameters<Sdk['tool']>[2] }).shape, async args => ({
            content: [{ type: 'text' as const, text: JSON.stringify(await input.callTool(tool.name, args)) }],
          }))),
        }),
      },
      hooks: {
        PreToolUse: [{
          hooks: [async hook => {
            const name = 'tool_name' in hook ? hook.tool_name : 'unknown';
            if (ours.has(name)) return {};
            onForeign(name);
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: 'That tool is not available here.' } };
          }],
        }],
      },
    };
  }

  /** Starts a session with the same settings as a real one, and never sends it a message, so no model is asked anything. */
  async models(): Promise<AgentModel[]> {
    const launch = this.detector.launch('claude');
    if (!launch) return [];
    const sdk = this.sdk ?? await import('@anthropic-ai/claude-agent-sdk');
    const abortController = new AbortController();
    const noMessage = (async function* (): AsyncGenerator<never> {
      if (!abortController.signal.aborted) await new Promise(resolve => abortController.signal.addEventListener('abort', resolve, { once: true }));
    })();
    const savedKey = this.savedApiKey();
    const session = sdk.query({ prompt: noMessage, options: this.options({ system: '', prompt: '', tools: [], callTool: async () => null }, sdk, launch, Boolean(savedKey), abortController, () => {}, savedKey) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A CLI that never answers still has to be let go.
      const rows = await Promise.race([session.supportedModels(), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Too slow.')), this.listModelsMs); })]);
      return rows.map(model => ({ id: model.value, name: model.displayName, description: model.description || null, isDefault: model.value === 'default' }));
    } finally {
      clearTimeout(timer);
      abortController.abort();
      session.close();
    }
  }

  /**
   * One web search in a session of its own. It has Claude Code's WebSearch and nothing else, so nothing of the library, the
   * chat, or our tools is in it. A hook lets one search through, for only the words it was given, and the results come from
   * that search's own output, never from what the model writes. The session ends as soon as the search has run.
   */
  async search(request: NativeSearch, signal: AbortSignal): Promise<NativeSearchAnswer> {
    const launch = this.detector.launch('claude');
    if (!launch) throw new Error('Claude Code could not be found.');
    const status = await this.refreshStatus();
    if (!status.ready) throw new Error(status.problem ?? GENERIC);
    const savedKey = this.savedApiKey();
    const apiKey = Boolean(savedKey) || status.method === 'apiKey';
    if (request.forbidApiKey && apiKey) {
      throw new Error('Claude Code switched to API key billing since this search card was made, so nothing ran. Ask again for a new card.');
    }
    const sdk = this.sdk ?? await import('@anthropic-ai/claude-agent-sdk');
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) abortController.abort();
    let searches = 0;
    let searched = false;
    let foreign: string | null = null;
    const hits: unknown[] = [];
    let notes = '';
    const options: Options = {
      abortController,
      pathToClaudeCodeExecutable: launch.path,
      cwd: this.workDirectory,
      env: { ...launch.environment, ...(savedKey ? { ANTHROPIC_API_KEY: savedKey } : {}), ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_AGENT_SDK_CLIENT_APP: `fn-internet/${this.version}` },
      tools: [SEARCH_TOOL],
      allowedTools: [SEARCH_TOOL],
      strictMcpConfig: true,
      mcpServers: {},
      settingSources: [],
      persistSession: false,
      permissionMode: 'dontAsk',
      permissionPrompts: 'none',
      maxTurns: SEARCH_MODEL_TURNS,
      ...(apiKey ? { maxBudgetUsd: SEARCH_BUDGET_USD } : {}),
      systemPrompt: request.system,
      hooks: {
        PreToolUse: [{
          hooks: [async hook => {
            const name = 'tool_name' in hook ? hook.tool_name : 'unknown';
            const refusal = searchToolRefusal(name, 'tool_input' in hook ? hook.tool_input : undefined, request, searches);
            if (!refusal) { searches += 1; return {}; }
            if (name !== SEARCH_TOOL) foreign = name;
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: refusal } };
          }],
        }],
        PostToolUse: [{
          hooks: [async hook => {
            if (!('tool_name' in hook) || hook.tool_name !== SEARCH_TOOL) return {};
            const output = 'tool_response' in hook ? hook.tool_response : undefined;
            hits.push(...webSearchHits(output));
            notes = webSearchNotes(output);
            searched = true;
            // The results are in hand, so this session's model never reads them.
            return { continue: false, stopReason: 'The search has run.' };
          }],
        }],
      },
    };
    const session = sdk.query({ prompt: request.prompt, options });
    const cost = apiKey ? `Billed to the Anthropic API key Claude Code uses, about $0.01 for the search plus a little for the words, up to $${SEARCH_BUDGET_USD.toFixed(2)}.` : 'No charge per search. It uses some of your Claude plan.';
    let started = false;
    try {
      for await (const message of session) {
        if (foreign) throw new SearchStopped(`Claude tried to use ${foreign}, so its search was stopped.`);
        if (searched) break;
        if (message.type === 'system') {
          if (message.subtype !== 'init') continue;
          const problem = checkSearchSessionStart(message, { apiKey, cwd: this.workDirectory });
          if (problem) throw new SearchStopped(`Claude Code's search was stopped before it ran, because ${problem}.`);
          started = true;
          continue;
        }
        if (!started) throw new SearchStopped('Claude Code did not report its settings, so its search was stopped.');
        if (message.type === 'assistant') {
          if (message.error) throw new SearchStopped(message.error === 'rate_limit' || message.error === 'billing_error' ? USAGE_LIMIT : message.error === 'authentication_failed' ? SIGNED_OUT : SEARCH_FAILED);
          for (const block of message.message.content) {
            const name = block.type === 'tool_use' || block.type === 'server_tool_use' || block.type === 'mcp_tool_use' ? block.name : null;
            if (name !== null && name !== SEARCH_TOOL) throw new SearchStopped(`Claude tried to use ${name}, so its search was stopped.`);
          }
        } else if (message.type === 'rate_limit_event' && message.rate_limit_info.status === 'rejected') {
          throw new SearchStopped(USAGE_LIMIT);
        } else if (message.type === 'result') break;
      }
    } catch (error) {
      if (error instanceof SearchStopped) throw new Error(error.message);
      if (!searched) throw new Error(signal.aborted ? 'Claude did not finish searching in time.' : SEARCH_FAILED);
    } finally {
      signal.removeEventListener('abort', onAbort);
      abortController.abort();
      session.close();
    }
    if (foreign) throw new Error(`Claude tried to use ${foreign}, so its search was stopped.`);
    if (!searched) throw new Error('Claude did not search the web. Try asking again.');
    return { results: hits, ...(notes ? { notes } : {}), cost };
  }

  async *turn(input: TurnInput, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    const launch = this.detector.launch('claude');
    if (!launch) { yield { type: 'failed', code: 'refused_start', message: 'Claude Code could not be found.' }; return; }
    const sdk = this.sdk ?? await import('@anthropic-ai/claude-agent-sdk');
    const savedKey = this.savedApiKey();
    const apiKey = Boolean(savedKey) || (await this.status()).method === 'apiKey';
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) abortController.abort();
    let foreign: string | null = null;
    const session = sdk.query({ prompt: claudePrompt(input.prompt, input.images), options: this.options(input, sdk, launch, apiKey, abortController, name => { foreign = name; }, savedKey) });
    const ours = input.tools.map(tool => claudeToolName(tool.name));
    let started = false;
    let streamed = false;
    let wroteText = false;
    try {
      for await (const message of session) {
        if (signal.aborted) return;
        if (foreign) { yield { type: 'foreign_tool', name: foreign }; return; }
        if (message.type === 'system') {
          if (started && message.subtype === 'api_retry') yield { type: 'retrying', attempt: message.attempt, of: message.max_retries };
          if (started && message.subtype === 'thinking_tokens') yield { type: 'thinking' };
          if (message.subtype !== 'init') continue;
          const problem = checkSessionStart(message, { tools: ours, apiKey, cwd: this.workDirectory });
          if (problem) { yield { type: 'failed', code: 'refused_start', message: `Claude Code was stopped before answering, because ${problem}.` }; return; }
          started = true;
          continue;
        }
        if (!started) { yield { type: 'failed', code: 'refused_start', message: 'Claude Code did not report its settings, so it was stopped.' }; return; }
        if (message.type === 'stream_event') {
          if (message.parent_tool_use_id) continue;
          const { event } = message;
          if (event.type === 'message_start' && wroteText) { wroteText = false; yield { type: 'text', text: '\n\n' }; }
          // Only that it thinks: the thinking itself never leaves here.
          if ((event.type === 'content_block_start' && (event.content_block.type === 'thinking' || event.content_block.type === 'redacted_thinking'))
            || (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta')) yield { type: 'thinking' };
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            streamed = true;
            wroteText = true;
            yield { type: 'text', text: event.delta.text };
          }
        } else if (message.type === 'assistant') {
          if (message.error) {
            yield message.error === 'rate_limit' || message.error === 'billing_error'
              ? { type: 'failed', code: 'usage_limit', message: USAGE_LIMIT }
              : { type: 'failed', code: 'runtime_failed', message: message.error === 'authentication_failed' ? SIGNED_OUT : GENERIC };
            return;
          }
          for (const block of message.message.content) {
            if (block.type === 'text' && !streamed) { wroteText = true; yield { type: 'text', text: block.text }; }
            const name = block.type === 'tool_use' ? block.name : block.type === 'server_tool_use' || block.type === 'mcp_tool_use' ? block.name : null;
            if (name !== null && !ours.includes(name)) { yield { type: 'foreign_tool', name }; return; }
          }
          streamed = false;
        } else if (message.type === 'rate_limit_event' && message.rate_limit_info.status === 'rejected') {
          // A CLI can wait here for the window to reopen, so stop instead of holding the turn.
          yield { type: 'failed', code: 'usage_limit', message: USAGE_LIMIT };
          return;
        } else if (message.type === 'result') {
          const used = claudeUsage(message.modelUsage);
          if (used) yield { type: 'usage', ...used };
          if (message.subtype !== 'success') yield { type: 'failed', code: 'runtime_failed', message: STOPPED[message.subtype] ?? GENERIC };
          else if (message.is_error) yield { type: 'failed', code: 'runtime_failed', message: GENERIC };
          return;
        }
      }
      if (!started) yield { type: 'failed', code: 'refused_start', message: GENERIC };
    } catch {
      if (!signal.aborted) yield { type: 'failed', code: 'runtime_failed', message: GENERIC };
    } finally {
      signal.removeEventListener('abort', onAbort);
      abortController.abort();
      session.close();
    }
  }
}
