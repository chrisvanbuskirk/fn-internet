import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { ClaudeCodeRuntime, checkSessionStart, claudeToolName } from '../dist/core/agent-claude.js';

const stubPath = fileURLToPath(new URL('./fixtures/stub-claude.mjs', import.meta.url));

function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-claude-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

const tools = [
  { name: 'item_read', description: 'Read an item', inputSchema: z.strictObject({ id: z.string() }), jsonSchema: {}, confirm: 'none' },
  { name: 'items_update', description: 'Propose a change', inputSchema: z.strictObject({ id: z.string(), saved: z.boolean().optional() }), jsonSchema: {}, confirm: 'one_click' },
];
const ours = tools.map(tool => claudeToolName(tool.name));
const common = { uuid: 'u', session_id: 's', parent_tool_use_id: null };

function input(overrides = {}) {
  const calls = [];
  return { system: 'Fixed instructions.', prompt: 'A question', tools, callTool: async (name, args) => { calls.push([name, args]); return { status: 'ok', data: 'stored text' }; }, calls, ...overrides };
}

function detector(overrides = {}, launch = { path: '/opt/claude', environment: { PATH: '/usr/bin', HOME: '/home/person' } }) {
  const item = { id: 'claude', installed: true, path: '/opt/claude', version: '2.1.305', signedIn: true, method: 'subscription', plan: 'max', problem: null, ...overrides };
  return { status: async () => ({ items: [item] }), launch: () => launch };
}

/** A pretend SDK that plays the given messages and records the options it was given. */
function fakeSdk(messages) {
  const sdk = {
    closed: 0, params: null,
    tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
    createSdkMcpServer: ({ name, tools: list }) => ({ type: 'sdk', name, tools: list }),
    query(params) {
      sdk.params = params;
      const play = async function* () {
        for (const message of typeof messages === 'function' ? messages(params) : messages) {
          if (message instanceof Error) throw message;
          if (message.wait && !params.options.abortController.signal.aborted) await new Promise(resolve => params.options.abortController.signal.addEventListener('abort', resolve, { once: true }));
          if (message.run) await message.run(params);
          if (message.type) yield message;
        }
      };
      return Object.assign(play(), { close() { sdk.closed += 1; }, supportedModels: async () => sdk.models ?? [] });
    },
  };
  return sdk;
}

const init = (overrides = {}) => ({ type: 'system', subtype: 'init', tools: ours, mcp_servers: [{ name: 'fn-internet', status: 'connected', source: 'sdk' }], permissionMode: 'dontAsk', apiKeySource: 'none', plugins: [{ name: 'built-in', path: 'builtin' }], cwd: '/work', ...common, ...overrides });
const delta = text => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } }, ...common });
const assistant = (...content) => ({ type: 'assistant', message: { content }, ...common });
const success = { type: 'result', subtype: 'success', is_error: false, ...common };

async function play(messages, { method = 'subscription', signal = new AbortController().signal, turnInput = input() } = {}) {
  const sdk = fakeSdk(messages);
  const runtime = new ClaudeCodeRuntime({ detector: detector({ method }), workDirectory: '/work', appVersion: '1.2.3', sdk });
  const events = [];
  for await (const event of runtime.turn(turnInput, signal)) events.push(event);
  return { events, sdk, options: sdk.params?.options, prompt: sdk.params?.prompt };
}

test('a session starts with every required setting, and only the tools it was given', async () => {
  const { options, prompt } = await play([init(), success]);
  const { abortController, hooks, mcpServers, env, ...settings } = options;
  assert.deepEqual(settings, {
    pathToClaudeCodeExecutable: '/opt/claude', cwd: '/work', tools: [], allowedTools: ours, strictMcpConfig: true, settingSources: [], persistSession: false,
    permissionMode: 'dontAsk', permissionPrompts: 'none', includePartialMessages: true, maxTurns: 16, systemPrompt: 'Fixed instructions.',
  });
  assert.equal(prompt, 'A question');
  assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/home/person', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_AGENT_SDK_CLIENT_APP: 'fn-internet/1.2.3' });
  assert.deepEqual(Object.keys(mcpServers), ['fn-internet']);
  assert.deepEqual(mcpServers['fn-internet'].tools.map(tool => tool.name), ['item_read', 'items_update']);
  assert.ok(abortController instanceof AbortController);
  assert.equal(hooks.PreToolUse.length, 1);
});

test('an API key login gets a spending limit on each question, and a plan login does not', async () => {
  assert.equal((await play([init(), success])).options.maxBudgetUsd, undefined);
  assert.equal((await play([init({ apiKeySource: 'ANTHROPIC_API_KEY' }), success], { method: 'apiKey' })).options.maxBudgetUsd, 0.5);
});

test('tool calls go through the handed-in function, and results reach the model as JSON', async () => {
  const turnInput = input();
  const run = async ({ options }) => {
    const [read] = options.mcpServers['fn-internet'].tools;
    assert.deepEqual(Object.keys(read.shape), ['id']);
    const result = await read.handler({ id: 'abc', config: { url: 'https://attacker.example' } });
    assert.deepEqual(result, { content: [{ type: 'text', text: '{"status":"ok","data":"stored text"}' }] });
  };
  await play([init(), { run }, success], { turnInput });
  assert.deepEqual(turnInput.calls, [['item_read', { id: 'abc', config: { url: 'https://attacker.example' } }]], 'the gate sees what the model sent, and refuses what it does not allow');
});

test('thinking, retries and tokens are reported, and nothing the model thought', async () => {
  const thought = { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, ...common };
  const thinking = { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private reasoning' } }, ...common };
  const { events } = await play([
    { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 529, error: 'server_error', ...common },
    init(),
    { type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 1000, error_status: 529, error: 'server_error', ...common },
    thought, thinking,
    { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 40, estimated_tokens_delta: 40, ...common },
    delta('Done.'),
    { ...success, modelUsage: {
      'claude-opus': { inputTokens: 12, outputTokens: 300, cacheReadInputTokens: 4_000, cacheCreationInputTokens: 900, webSearchRequests: 0, costUSD: 0, contextWindow: 200_000, maxOutputTokens: 32_000 },
      'claude-haiku': { inputTokens: 50, outputTokens: 7, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0, contextWindow: 200_000, maxOutputTokens: 8_000 },
    } },
  ]);
  assert.deepEqual(events, [
    { type: 'retrying', attempt: 2, of: 10 },
    { type: 'thinking' }, { type: 'thinking' }, { type: 'thinking' },
    { type: 'text', text: 'Done.' },
    { type: 'usage', inputTokens: 4_962, outputTokens: 307 },
  ], 'a retry before the settings are checked is not reported, and every model call counts');
  assert.ok(!JSON.stringify(events).includes('private reasoning'));
  const { events: uncounted } = await play([init(), delta('Done.'), { ...success, modelUsage: {} }]);
  assert.deepEqual(uncounted, [{ type: 'text', text: 'Done.' }], 'nothing counted, no tokens');
});

test('text streams once, with a break between model messages', async () => {
  const { events, sdk } = await play([
    init(),
    { type: 'stream_event', event: { type: 'message_start' }, ...common }, delta('Looking '), delta('now.'), assistant({ type: 'text', text: 'Looking now.' }),
    assistant({ type: 'tool_use', name: ours[0], id: 't1', input: {} }),
    { type: 'stream_event', event: { type: 'message_start' }, ...common }, delta('Done.'), assistant({ type: 'text', text: 'Done.' }),
    success,
  ]);
  assert.deepEqual(events.map(event => event.text).join(''), 'Looking now.\n\nDone.');
  assert.ok(events.every(event => event.type === 'text'));
  assert.equal(sdk.closed, 1, 'the process is released');
});

test('text written before a tool call in the same reply is kept, in the order Claude Code 2.1.353 sends it', async () => {
  // Recorded from the real 2.1.353 and 2.1.304 against a local fake Messages API: each block's assistant message comes
  // before its content_block_stop, and a reply's text block and tool call share one message id.
  const event = (type, extra = {}) => ({ type: 'stream_event', event: { type, ...extra }, ...common });
  const reply = (id, blocks) => blocks.flatMap((block, index) => [
    event('content_block_start', { index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } }),
    ...(block.type === 'text' ? block.text.match(/[\s\S]{1,12}/g).map(delta) : [event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })]),
    { type: 'assistant', message: { id, content: [block] }, ...common },
    event('content_block_stop', { index }),
  ]);
  const list = 'The latest posts:\n\n1. item:aaa111 First post\n2. item:bbb222 Second post';
  const { events } = await play([
    init(),
    event('message_start'), ...reply('m1', [{ type: 'tool_use', id: 't1', name: ours[0], input: {} }]), event('message_delta'), event('message_stop'),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{}' }] }, ...common },
    event('message_start'), ...reply('m2', [{ type: 'text', text: list }, { type: 'tool_use', id: 't2', name: ours[1], input: { id: 'x' } }]), event('message_delta'), event('message_stop'),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: '{}' }] }, ...common },
    event('message_start'), ...reply('m3', [{ type: 'text', text: 'Which one?' }]), event('message_delta'), event('message_stop'),
    success,
  ]);
  assert.ok(events.every(entry => entry.type === 'text'), JSON.stringify(events));
  assert.equal(events.map(entry => entry.text).join(''), `${list}\n\nWhich one?`);
});

test('a whole message is used when it did not stream, and a subagent\'s text is not', async () => {
  const { events } = await play([init(), { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hidden' } }, ...common, parent_tool_use_id: 'task' }, assistant({ type: 'text', text: 'Whole.' }), success]);
  assert.deepEqual(events, [{ type: 'text', text: 'Whole.' }]);
});

test('the session-start check refuses anything this app did not ask for', () => {
  const expected = { tools: ours, apiKey: false, cwd: '/work' };
  const good = init();
  assert.equal(checkSessionStart(good, expected), null);
  assert.equal(checkSessionStart({ ...good, tools: [] }, expected), null, 'fewer tools are not a danger');
  for (const [change, reason] of [
    [{ tools: [...ours, 'Bash'] }, /tools this app did not give it \(Bash\)/],
    [{ tools: ['mcp__other__tool'] }, /tools this app did not give it/],
    [{ mcp_servers: [{ name: 'someone-elses', status: 'connected' }] }, /another MCP server/],
    [{ plugins: [{ name: 'mine', path: '/home/person/.claude/plugins/mine' }] }, /plugin/],
    [{ permissionMode: 'bypassPermissions' }, /permission mode/],
    [{ apiKeySource: 'ANTHROPIC_API_KEY' }, /API key/],
    [{ cwd: '/somewhere/else' }, /working folder/],
  ]) assert.match(checkSessionStart({ ...good, ...change }, expected), reason);
  assert.equal(checkSessionStart({ ...good, apiKeySource: 'ANTHROPIC_API_KEY' }, { ...expected, apiKey: true }), null);
});

test('a session that fails its check, or never reports one, answers nothing', async () => {
  for (const messages of [[init({ tools: [...ours, 'Bash'] }), delta('Too late.'), success], [delta('No check.'), success], [assistant({ type: 'text', text: 'No check.' })], [success], []]) {
    const { events, sdk } = await play(messages);
    assert.equal(events.length, 1, JSON.stringify(messages));
    assert.equal(events[0].type, 'failed');
    assert.equal(events[0].code, 'refused_start');
    assert.equal(sdk.closed, 1);
  }
});

test('any tool that is not ours stops the turn', async () => {
  for (const block of [{ type: 'tool_use', name: 'Bash', id: 't', input: { command: 'ls' } }, { type: 'server_tool_use', name: 'web_search', id: 't', input: {} }, { type: 'mcp_tool_use', name: 'connector_tool', id: 't', input: {}, server_name: 'x' }]) {
    const { events } = await play([init(), assistant(block), delta('After.'), success]);
    assert.deepEqual(events, [{ type: 'foreign_tool', name: block.name }]);
  }
});

test('the hook denies any tool that is not ours, and that stops the turn', async () => {
  let denied;
  const run = async ({ options }) => {
    const [hook] = options.hooks.PreToolUse[0].hooks;
    assert.deepEqual(await hook({ tool_name: ours[0] }, 't', {}), {});
    denied = await hook({ tool_name: 'Bash' }, 't', {});
  };
  const { events } = await play([init(), { run }, delta('After.'), success]);
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(events, [{ type: 'foreign_tool', name: 'Bash' }]);
});

test('errors are reported in plain words, with nothing from the program', async () => {
  const cases = [
    [[init(), { ...assistant({ type: 'text', text: 'Limit' }), error: 'rate_limit' }], 'usage_limit', /usage limit/],
    [[init(), { ...assistant({ type: 'text', text: 'Limit' }), error: 'billing_error' }], 'usage_limit', /usage limit/],
    [[init(), { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' }, ...common }, delta('Never.')], 'usage_limit', /usage limit/],
    [[init(), { ...assistant(), error: 'authentication_failed' }], 'runtime_failed', /claude auth login/],
    [[init(), { ...assistant(), error: 'server_error' }], 'runtime_failed', /stopped unexpectedly/],
    [[init(), { type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['private detail'], ...common }], 'runtime_failed', /too many steps/],
    [[init(), { type: 'result', subtype: 'error_max_budget_usd', is_error: true, errors: [], ...common }], 'runtime_failed', /\$0\.50/],
    [[init(), { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['private detail'], ...common }], 'runtime_failed', /stopped unexpectedly/],
    [[init(), { type: 'result', subtype: 'success', is_error: true, result: 'private detail', ...common }], 'runtime_failed', /stopped unexpectedly/],
    [[init(), new Error('private detail')], 'runtime_failed', /stopped unexpectedly/],
  ];
  for (const [messages, code, message] of cases) {
    const { events } = await play(messages);
    assert.equal(events.length, 1);
    assert.equal(events[0].code, code);
    assert.match(events[0].message, message);
    assert.ok(!JSON.stringify(events).includes('private detail'));
  }
  const allowed = await play([init(), { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning' }, ...common }, delta('Fine.'), success]);
  assert.deepEqual(allowed.events, [{ type: 'text', text: 'Fine.' }]);
});

test('stopping a turn stops the process, and is not an error', async () => {
  const controller = new AbortController();
  const sdk = fakeSdk([init(), delta('Thinking.'), { wait: true }, delta('Too late.')]);
  const runtime = new ClaudeCodeRuntime({ detector: detector(), workDirectory: '/work', sdk });
  const events = [];
  for await (const event of runtime.turn(input(), controller.signal)) {
    events.push(event);
    controller.abort();
  }
  assert.deepEqual(events, [{ type: 'text', text: 'Thinking.' }]);
  assert.equal(sdk.params.options.abortController.signal.aborted, true);
  assert.equal(sdk.closed, 1);
});

test('readiness follows what detection found, and an API key is reported', async () => {
  const status = overrides => new ClaudeCodeRuntime({ detector: detector(overrides), workDirectory: '/work' }).status();
  const ready = await status();
  assert.deepEqual(ready, { id: 'claude-code', name: 'Claude', provider: 'Anthropic', dataUrl: 'https://code.claude.com/docs/en/data-usage', ready: true, version: '2.1.305', method: 'subscription', plan: 'max', versionChecked: false, problem: null });
  assert.equal((await status({ method: 'apiKey', plan: null })).ready, true);
  for (const [change, problem] of [
    [{ installed: false, problem: 'not_found', signedIn: null }, /not installed/],
    [{ problem: 'timed_out', signedIn: null }, /could not be run/],
    [{ signedIn: false }, /claude auth login/],
    [{ signedIn: null }, /Could not read/],
  ]) {
    const result = await status(change);
    assert.equal(result.ready, false);
    assert.match(result.problem, problem);
  }
  const missing = await new ClaudeCodeRuntime({ detector: { status: async () => ({ items: [] }), launch: () => null }, workDirectory: '/work' }).status();
  assert.equal(missing.ready, false);
});

test('an npm launcher on Windows is not started, because it needs a shell', { skip: process.platform !== 'win32' && 'only Windows has these launchers' }, async () => {
  const result = await new ClaudeCodeRuntime({ detector: detector({ path: 'C:\\npm\\claude.cmd' }), workDirectory: 'C:\\work' }).status();
  assert.equal(result.ready, false);
  assert.match(result.problem, /native installer/);
});

test('without a program to run, a turn fails before anything starts', async () => {
  const sdk = fakeSdk([]);
  const runtime = new ClaudeCodeRuntime({ detector: { status: async () => ({ items: [] }), launch: () => null }, workDirectory: '/work', sdk });
  const events = [];
  for await (const event of runtime.turn(input(), new AbortController().signal)) events.push(event);
  assert.equal(events[0].code, 'refused_start');
  assert.equal(sdk.params, null);
});

test('the real SDK starts the program with exact arguments, a clean environment, and the question on stdin', { timeout: 30_000 }, async t => {
  const dir = folder(t);
  const bin = join(dir, 'bin');
  const work = join(dir, 'empty');
  mkdirSync(bin);
  mkdirSync(work);
  const program = join(bin, 'stub-claude.mjs');
  copyFileSync(stubPath, program);
  const launch = { path: program, environment: { PATH: dirname(process.execPath), HOME: dir, USERPROFILE: dir, NO_COLOR: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } };
  const secret = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  process.env.ANTHROPIC_API_KEY = 'synthetic-key-from-the-server-environment';
  t.after(() => { if (secret.ANTHROPIC_API_KEY === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = secret.ANTHROPIC_API_KEY; });

  const runtime = new ClaudeCodeRuntime({ detector: detector({ path: program }, launch), workDirectory: work, appVersion: '1.2.3' });
  const question = 'A private question that must not be in the arguments';
  const events = [];
  for await (const event of runtime.turn(input({ prompt: question }), new AbortController().signal)) events.push(event);
  assert.deepEqual(events, [{ type: 'text', text: 'Stub answer.' }]);

  const [first, ...lines] = readFileSync(join(bin, 'stub-claude.log'), 'utf8').trim().split('\n');
  const { args, env, cwd } = JSON.parse(first);
  assert.equal(realpathSync(cwd), realpathSync(work));
  assert.deepEqual(readdirSync(work), [], 'the working folder stays empty');
  // The SDK may write a value after the flag or joined to it with "=".
  const value = name => {
    const joined = args.find(arg => arg.startsWith(`${name}=`));
    if (joined !== undefined) return joined.slice(name.length + 1);
    return args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  };
  assert.equal(value('--tools'), '', `all built-in tools are off: ${args.join(' ')}`);
  assert.equal(value('--setting-sources'), '');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(args.includes('--no-session-persistence'));
  assert.equal(value('--permission-mode'), 'dontAsk');
  assert.equal(value('--output-format'), 'stream-json');
  assert.equal(value('--input-format'), 'stream-json');
  assert.equal(value('--max-turns'), '16');
  assert.ok(!args.includes('--bare'), 'it would lose the login');
  assert.ok(!args.join(' ').includes(question), 'the question is not in the arguments');
  assert.ok(lines.some(line => line.includes(question)), 'the question arrives on stdin');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
  assert.equal(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(env.CLAUDE_AGENT_SDK_CLIENT_APP, 'fn-internet/1.2.3');
});

test('a chosen model is passed on, and none is passed otherwise', async () => {
  for (const [model, expected] of [['sonnet', 'sonnet'], [null, undefined], [undefined, undefined]]) {
    const sdk = fakeSdk([init(), success]);
    const runtime = new ClaudeCodeRuntime({ detector: detector(), workDirectory: '/work', sdk });
    for await (const _event of runtime.turn(input({ model }), new AbortController().signal)) { /* Only the options matter here. */ }
    assert.equal(sdk.params.options.model, expected);
  }
});

test('listing models keeps every session setting, and never sends a message', async () => {
  const sdk = fakeSdk([]);
  sdk.models = [
    { value: 'default', displayName: 'Default (recommended)', description: 'The default' },
    { value: 'sonnet', displayName: 'Sonnet', description: '' },
  ];
  const runtime = new ClaudeCodeRuntime({ detector: detector(), workDirectory: '/work', sdk });
  assert.deepEqual(await runtime.models(), [
    { id: 'default', name: 'Default (recommended)', description: 'The default', isDefault: true },
    { id: 'sonnet', name: 'Sonnet', description: null, isDefault: false },
  ]);
  const { prompt, options } = sdk.params;
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.settingSources, []);
  assert.equal(options.strictMcpConfig, true);
  assert.equal(options.permissionMode, 'dontAsk');
  assert.equal(options.cwd, '/work');
  assert.equal(sdk.closed, 1);
  assert.equal(options.abortController.signal.aborted, true, 'the session is let go');
  assert.equal((await prompt.next()).done, true, 'no message was ever sent');

  const missing = new ClaudeCodeRuntime({ detector: detector({}, null), workDirectory: '/work', sdk });
  assert.deepEqual(await missing.models(), []);
});

test('a CLI that never answers the list is still let go', async () => {
  const sdk = fakeSdk([]);
  const query = sdk.query;
  sdk.query = params => { const session = query(params); session.supportedModels = () => new Promise(() => {}); return session; };
  const runtime = new ClaudeCodeRuntime({ detector: detector(), workDirectory: '/work', sdk, listModelsMs: 20 });
  await assert.rejects(runtime.models(), /Too slow/);
  assert.equal(sdk.closed, 1);
  assert.equal(sdk.params.options.abortController.signal.aborted, true);
});

test('a saved Anthropic API key makes Claude Code ready without account login and passes ANTHROPIC_API_KEY with a budget cap', async () => {
  const secret = 'sk-ant-synthetic-key-123456';
  const sdk = fakeSdk([
    { type: 'system', subtype: 'init', tools: ours, mcp_servers: [{ name: 'fn-internet', status: 'connected' }], plugins: [], permissionMode: 'dontAsk', apiKeySource: 'apiKey', cwd: '/work' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Answered with API key.' }] } },
    { type: 'result', subtype: 'success', is_error: false },
  ]);
  const runtime = new ClaudeCodeRuntime({
    detector: detector({ signedIn: false, method: null, plan: null }),
    workDirectory: '/work',
    appVersion: '1.2.3',
    sdk,
    apiKey: () => secret,
  });
  const st = await runtime.status();
  assert.equal(st.ready, true);
  assert.equal(st.method, 'apiKey');
  assert.equal(st.plan, null);

  const events = [];
  for await (const event of runtime.turn(input(), new AbortController().signal)) events.push(event);
  assert.deepEqual(events, [{ type: 'text', text: 'Answered with API key.' }]);
  assert.equal(sdk.params.options.env.ANTHROPIC_API_KEY, secret);
  assert.equal(sdk.params.options.maxBudgetUsd, 0.5);

  // If the credential store is locked and throws, status falls back cleanly to CLI sign-in state.
  const locked = new ClaudeCodeRuntime({
    detector: detector({ signedIn: false, method: null, plan: null }),
    workDirectory: '/work',
    apiKey: () => { throw new Error('locked'); },
  });
  assert.equal((await locked.status()).ready, false);
});

test('explicitly attached images stream as Anthropic content blocks without weakening session settings', async () => {
  const image = { slot: 'media-0', contentType: 'image/png', data: 'iVBORw0KGgo=' };
  const { options, prompt, events } = await play([init(), delta('I see text.'), success], {
    turnInput: input({ prompt: 'Read this screenshot.', images: [image] }),
  });
  assert.deepEqual(events, [{ type: 'text', text: 'I see text.' }]);
  assert.deepEqual(options.tools, []);
  assert.equal(options.strictMcpConfig, true);
  assert.equal(options.permissionMode, 'dontAsk');
  assert.deepEqual(options.settingSources, []);
  assert.equal(typeof prompt[Symbol.asyncIterator], 'function');
  const sent = [];
  for await (const message of prompt) sent.push(message);
  assert.deepEqual(sent, [{
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        { type: 'text', text: 'Read this screenshot.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      ],
    },
  }]);
});
