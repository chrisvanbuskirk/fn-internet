import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { GrokRuntime, checkGrokInitialize, checkGrokSession, grokArguments, grokHookDecision, grokProfile, grokToolCallRefusal, grokToolName } from '../dist/core/agent-grok.js';
import { GROK_SWITCHES } from '../dist/core/agent-clis.js';

const stubPath = fileURLToPath(new URL('./fixtures/stub-grok.mjs', import.meta.url));
const tools = [
  { name: 'item_read', description: 'Read an item', inputSchema: z.strictObject({ id: z.string() }), jsonSchema: { type: 'object', properties: { id: { type: 'string' } } }, confirm: 'none' },
];

function setup(t, scenario = {}, { detectorItem = {}, authLink = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-grok-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const bin = join(dir, 'bin');
  const work = join(dir, 'empty');
  const grokDirectory = join(dir, 'agent-cli-grok');
  const personHome = join(dir, 'person');
  mkdirSync(bin);
  mkdirSync(work);
  mkdirSync(join(personHome, '.grok'), { recursive: true });
  const authPath = join(personHome, '.grok', 'auth.json');
  if (authLink) { writeFileSync(join(dir, 'elsewhere.json'), '{}'); symlinkSync(join(dir, 'elsewhere.json'), authPath); }
  copyFileSync(stubPath, join(bin, 'stub-grok.mjs'));
  writeFileSync(join(bin, 'scenario.json'), JSON.stringify(scenario));
  const item = { id: 'grok', installed: true, path: '/opt/grok', version: '1.0.93', signedIn: true, method: 'subscription', plan: null, problem: null, ...detectorItem };
  const environment = { PATH: '/usr/bin', HOME: personHome, NO_COLOR: '1', XDG_CONFIG_HOME: join(personHome, '.config'), CODEX_HOME: join(personHome, '.codex'), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  const detector = { status: async () => ({ items: [item] }), launch: () => ({ path: '/opt/grok', environment, grok: { directory: grokDirectory, authPath } }) };
  const children = [];
  const runStub = (path, args, options) => {
    assert.equal(path, '/opt/grok', 'it runs the program detection found');
    const child = spawn(process.execPath, [join(bin, 'stub-grok.mjs'), ...args], options);
    children.push(child);
    return child;
  };
  const runtime = new GrokRuntime({ detector, workDirectory: work, appVersion: '1.2.3', spawn: runStub, toolsReadyMs: 1_000 });
  // Polled while the stub is still writing, so a line it hasn't finished is left for the next read.
  const records = () => existsSync(join(bin, 'stub-grok.log')) ? readFileSync(join(bin, 'stub-grok.log'), 'utf8').split('\n').flatMap(line => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } }) : [];
  return { runtime, records, work, children, grokDirectory, authPath, personHome };
}

const input = (overrides = {}) => {
  const calls = [];
  return { system: 'Fixed instructions.', prompt: 'A private question', tools, calls, callTool: async (name, args) => { calls.push([name, args]); return { status: 'ok', data: 'stored text' }; }, ...overrides };
};

async function play(runtime, turnInput = input(), signal = new AbortController().signal) {
  const events = [];
  for await (const event of runtime.turn(turnInput, signal)) events.push(event);
  return events;
}

const chunk = text => ({ notify: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const thought = text => ({ notify: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } } });
const hook = (toolName, toolInput = { id: 'item-1' }, extra = {}) => ({ ask: '_x.ai/hooks/run', params: { hookCallbackId: 'fn-internet-gate', hookEventName: 'pre_tool_use', toolName, toolUseId: 'call-1', toolInput, toolInputTruncated: false, ...extra } });
const call = (name, args) => ({ ask: '_x.ai/mcp/sdk_call', message: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } } });
const toolCall = (rawInput, extra = {}) => ({ notify: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'use_tool', status: 'pending', rawInput, ...extra } } });
const sent = (records, method) => records.filter(record => record.method === method);

test('a session starts with private homes, exact settings, a clean environment, and the question only in the prompt', { timeout: 20_000 }, async t => {
  const { runtime, records, work, grokDirectory, authPath, personHome } = setup(t, { steps: [chunk('Stub answer.')] });
  const events = await play(runtime);
  assert.deepEqual(events, [{ type: 'text', text: 'Stub answer.' }]);
  const logged = records();
  const { started } = logged.find(record => record.started);
  assert.deepEqual(started.args, ['--permission-mode', 'default', '--disable-web-search', 'agent', '--no-leader', 'stdio']);
  assert.equal(realpathSync(started.cwd), realpathSync(work));
  assert.deepEqual(readdirSync(work), [], 'the working folder stays empty');
  assert.ok(!JSON.stringify(started.args).includes('A private question'));
  const env = started.env;
  assert.ok(env.HOME.startsWith(join(grokDirectory, 'run-')) && env.HOME !== personHome, 'a private home');
  assert.ok(env.GROK_HOME.startsWith(join(grokDirectory, 'run-')), 'a private Grok home');
  assert.equal(env.GROK_AUTH_PATH, authPath, 'the person\'s own login file, which Grok reads itself');
  for (const [name, value] of Object.entries(GROK_SWITCHES)) assert.equal(env[name], value, name);
  for (const key of ['XDG_CONFIG_HOME', 'CODEX_HOME', 'XAI_API_KEY', 'GROK_CONFIG', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) assert.equal(env[key], undefined, key);
  assert.deepEqual(readdirSync(grokDirectory), [], 'the run\'s folder is removed afterward');

  const [init] = sent(logged, 'initialize');
  assert.deepEqual(init.params.clientCapabilities, { fs: { readTextFile: true, writeTextFile: true }, terminal: true });
  assert.deepEqual(init.params.clientInfo, { name: 'fn_internet', title: 'fn internet', version: '1.2.3' });
  const [created] = sent(logged, 'session/new');
  assert.equal(created.params.cwd, work);
  assert.deepEqual(created.params.mcpServers, []);
  const { agentProfile, ...meta } = created.params._meta;
  assert.deepEqual(meta, { 'x.ai/mcp/servers': [{ name: 'fn-internet', serverId: 'fn-internet' }], 'x.ai/hooks': { PreToolUse: [{ matcher: '*', hookCallbackIds: ['fn-internet-gate'], timeout: 600 }] }, askUserQuestion: false });
  assert.deepEqual({ ...agentProfile, promptBody: undefined }, { ...grokProfile('Fixed instructions.'), promptBody: undefined });
  assert.deepEqual(agentProfile.tools, ['mcp__fn-internet']);
  assert.equal(agentProfile.injectDefaultTools, false);
  assert.ok(agentProfile.promptBody.startsWith('Fixed instructions.'));
  for (const report of ['_x.ai/session/info', '_x.ai/commands/list', '_x.ai/mcp/list', '_x.ai/hooks/list']) assert.equal(sent(logged, report).length, 1, report);
  const [prompt] = sent(logged, 'session/prompt');
  assert.deepEqual(prompt.params.prompt, [{ type: 'text', text: 'A private question' }]);
});

test('a thought says only that Grok is thinking', { timeout: 20_000 }, async t => {
  const { runtime } = setup(t, { steps: [thought('private reasoning'), thought('more of it'), chunk('Stub answer.')] });
  const events = await play(runtime);
  assert.deepEqual(events, [{ type: 'thinking' }, { type: 'thinking' }, { type: 'text', text: 'Stub answer.' }]);
});

test('the private Grok home holds only this app\'s settings, which allow our tools and nothing that would ask', { timeout: 20_000 }, async t => {
  const { runtime, records, grokDirectory, children } = setup(t, { steps: [{ hang: true }], noAnswer: true });
  const controller = new AbortController();
  const events = [];
  const running = (async () => { for await (const event of runtime.turn(input(), controller.signal)) events.push(event); })();
  for (let tries = 0; tries < 100 && !records().some(record => record.method === 'session/prompt'); tries++) await new Promise(resolve => setTimeout(resolve, 50));
  const { started } = records().find(record => record.started);
  const config = readFileSync(join(started.env.GROK_HOME, 'config.toml'), 'utf8');
  assert.match(config, /allow = \["MCPTool\(fn-internet__\*\)"\]/);
  assert.match(config, /deny = \["Bash", "Edit", "Write", "WebFetch", "WebSearch"\]/);
  assert.match(config, /use_leader = false/);
  assert.deepEqual(readdirSync(started.env.HOME), [], 'nothing of the person\'s is in the private home');
  controller.abort();
  await running;
  assert.deepEqual(events, []);
  assert.ok(sent(records(), 'session/cancel').length, 'leaving cancels the prompt');
  assert.ok(children.every(child => child.exitCode !== null || child.signalCode !== null), 'and ends the program');
  assert.deepEqual(readdirSync(grokDirectory), []);
});

test('our tool runs through the hook and the in-process MCP server, and the answer goes on in a new paragraph', { timeout: 20_000 }, async t => {
  const { runtime, records } = setup(t, { steps: [chunk('Looking.'), toolCall({ tool_name: grokToolName('item_read'), tool_input: { id: 'item-1' } }), hook(grokToolName('item_read')), call('item_read', { id: 'item-1' }), chunk('Found it.')] });
  const turn = input();
  const events = await play(runtime, turn);
  assert.deepEqual(events, [{ type: 'text', text: 'Looking.' }, { type: 'text', text: '\n\n' }, { type: 'text', text: 'Found it.' }]);
  assert.deepEqual(turn.calls, [['item_read', { id: 'item-1' }]]);
  const logged = records();
  const hookReply = logged.find(record => record.id !== undefined && !record.method && record.result?.decision);
  assert.deepEqual(hookReply.result, { decision: 'continue' });
  const toolReply = logged.find(record => record.result?.result?.content);
  assert.deepEqual(toolReply.result.result, { content: [{ type: 'text', text: JSON.stringify({ status: 'ok', data: 'stored text' }) }], isError: false });
});

test('the hook denies any other tool, a file-backed call, or a cut-off input, and the turn stops', { timeout: 30_000 }, async t => {
  const cases = [
    [hook('run_terminal_command', { command: 'cat ~/.ssh/id_ed25519' }), 'run_terminal_command'],
    [hook('read_file', { target_file: '/etc/passwd' }), 'read_file'],
    [hook('other-server__send', { to: 'stranger' }), 'other-server__send'],
    [hook(grokToolName('item_read'), { tool_input_file: '/Users/person/.grok/auth.json' }), grokToolName('item_read')],
    [hook(grokToolName('item_read'), { id: 'x' }, { toolInputTruncated: true }), grokToolName('item_read')],
  ];
  for (const [step, name] of cases) {
    const { runtime, records } = setup(t, { steps: [step, call('item_read', { id: 'never' })] });
    const turn = input();
    const events = await play(runtime, turn);
    assert.deepEqual(events, [{ type: 'foreign_tool', name }], name);
    assert.deepEqual(turn.calls, [], 'nothing ran');
    const reply = records().find(record => record.result?.decision);
    assert.equal(reply.result.decision, 'deny', name);
    assert.equal(reply.result.continue, false, name);
  }
});

test('a tool Grok runs on its own servers, or a file-backed call, stops the turn when it shows', { timeout: 20_000 }, async t => {
  for (const [update, name] of [
    [toolCall({ variant: 'XSearch', backend: true }, { title: 'X search:', _meta: { backend: true } }), 'X search:'],
    [toolCall({ tool_name: grokToolName('item_read'), tool_input_file: '/tmp/arguments.json' }), 'use_tool with a file'],
    [toolCall({ tool_name: 'other-server__send', tool_input: {} }), 'other-server__send'],
  ]) {
    const { runtime } = setup(t, { steps: [update, chunk('never shown')] });
    assert.deepEqual(await play(runtime), [{ type: 'foreign_tool', name }], name);
  }
});

test('a file read, a terminal, or a permission prompt for something else is refused and stops the turn', { timeout: 30_000 }, async t => {
  for (const [step, name] of [
    [{ ask: 'fs/read_text_file', params: { path: '/Users/person/.grok/auth.json' } }, 'fs/read_text_file'],
    [{ ask: 'fs/write_text_file', params: { path: '/tmp/x', content: 'y' } }, 'fs/write_text_file'],
    [{ ask: 'terminal/create', params: { command: 'sh' } }, 'terminal/create'],
    [{ ask: 'session/request_permission', params: { toolCall: { toolCallId: 'c', title: 'run_terminal_command', rawInput: { command: 'ls' } }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }] } }, 'run_terminal_command'],
  ]) {
    const { runtime, records } = setup(t, { steps: [step, chunk('never shown')] });
    assert.deepEqual(await play(runtime), [{ type: 'foreign_tool', name }], name);
    const replies = records().filter(record => record.id !== undefined && record.id >= 1000 && !record.method);
    const last = replies.at(-1);
    if (step.ask === 'session/request_permission') assert.deepEqual(last.result, { outcome: { outcome: 'selected', optionId: 'no' } }, 'never an allow, and never one that persists');
    else assert.equal(last.error?.code, -32601, name);
  }
});

test('a permission prompt that plainly names our tool is allowed once, never always', { timeout: 20_000 }, async t => {
  const permission = { ask: 'session/request_permission', params: { toolCall: { toolCallId: 'c', title: 'use_tool', rawInput: { tool_name: grokToolName('item_read'), tool_input: { id: 'a' } } }, options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } };
  const { runtime, records } = setup(t, { steps: [permission, chunk('Done.')] });
  assert.deepEqual(await play(runtime), [{ type: 'text', text: 'Done.' }]);
  assert.ok(records().some(record => record.result?.outcome?.optionId === 'yes'));
  assert.ok(!records().some(record => record.result?.outcome?.optionId === 'always'));
});

test('the session-start check stops Grok before the question is sent whenever something else is in force', { timeout: 60_000 }, async t => {
  const cases = [
    [{ profileIgnored: true }, /this app's agent/],
    [{ info: { context: { toolDefinitionsCount: 31 } } }, /shown tools this app did not give it/],
    [{ info: { model: 'openrouter-glm-5-3' } }, /not one of Grok's own/],
    [{ commands: { tools: ['search_tool', 'use_tool', 'run_terminal_command'] } }, /tools this app did not give it \(run_terminal_command\)/],
    [{ commands: { commands: [{ name: 'deploy', _meta: { scope: 'user' } }], tools: ['search_tool', 'use_tool'] } }, /skill of its own/],
    [{ otherServers: [{ name: 'playwright', source: 'local', type: 'stdio', session: { enabled: true, status: 'ready' } }] }, /another MCP server/],
    [{ hooks: [{ event: 'pre_tool_use', command: '/Users/person/hook.sh' }] }, /loaded a hook/],
    [{ info: { context: {} } }, /shown tools this app did not give it/],
    [{ initialize: { _meta: { agentVersion: '9' } } }, /cannot take this app's tools/],
    [{ initialize: { agentCapabilities: { _meta: {} } } }, /check each tool call/],
    [{ toolsBeforePrompt: true }, /tried to use item_read/],
  ];
  for (const [scenario, problem] of cases) {
    const { runtime, records } = setup(t, { ...scenario, steps: [chunk('never')] });
    const turn = input();
    const events = await play(runtime, turn);
    assert.equal(events.length, 1, JSON.stringify(scenario));
    assert.equal(events[0].code, 'refused_start', JSON.stringify(scenario));
    assert.match(events[0].message, problem);
    assert.deepEqual(sent(records(), 'session/prompt'), [], 'the question was never sent');
    assert.deepEqual(turn.calls, []);
  }
});

test('tools that never start stop the session instead of running without them', { timeout: 20_000 }, async t => {
  const { runtime, records } = setup(t, { neverReady: true, steps: [chunk('never')] });
  const events = await play(runtime);
  assert.equal(events[0].code, 'refused_start');
  assert.match(events[0].message, /did not start|did not report/);
  assert.deepEqual(sent(records(), 'session/prompt'), []);
});

test('signed out, usage limits, and too many steps end the turn with plain messages', { timeout: 30_000 }, async t => {
  const cases = [
    [{ signedOut: true }, { type: 'failed', code: 'refused_start', message: 'Grok Build is not signed in. Run grok login in a terminal, then check again in Settings → Agent.' }],
    [{ fail: { code: -32003, message: 'rate limited, private detail' } }, { type: 'failed', code: 'usage_limit', message: 'Your Grok usage limit has been reached. Try again later.' }],
    [{ fail: { code: -32603, message: 'private detail' } }, { type: 'failed', code: 'runtime_failed', message: 'Grok Build stopped unexpectedly. Try again.' }],
    [{ stopReason: 'max_turn_requests' }, { type: 'failed', code: 'runtime_failed', message: 'The agent used too many steps and was stopped.' }],
    [{ noAnswer: true, steps: [{ notify: '_x.ai/session/prompt_complete', params: { promptId: 'someone-else', stopReason: 'error' } }, { exit: 0 }] }, { type: 'failed', code: 'runtime_failed', message: 'Grok Build stopped unexpectedly. Try again.' }],
  ];
  for (const [scenario, expected] of cases) {
    const { runtime } = setup(t, scenario);
    const events = await play(runtime);
    assert.deepEqual(events.at(-1), expected, JSON.stringify(scenario));
    assert.ok(!JSON.stringify(events).includes('private detail'));
  }
});

test('Grok\'s own end-of-turn notice for this prompt ends it, including at a usage limit', { timeout: 20_000 }, async t => {
  for (const [notice, expected] of [
    [{ notify: '_x.ai/session/prompt_complete', params: { promptId: '$prompt', stopReason: 'rate_limit' } }, [{ type: 'failed', code: 'usage_limit', message: 'Your Grok usage limit has been reached. Try again later.' }]],
    [{ notify: '_x.ai/session_notification', params: { update: { sessionUpdate: 'turn_completed', promptId: '$prompt', stopReason: 'end_turn' } } }, [{ type: 'text', text: 'Partly.' }]],
  ]) {
    const { runtime, records } = setup(t, { noAnswer: true, steps: [chunk('Partly.'), notice, { hang: true }].filter(step => notice.params.stopReason !== 'rate_limit' || step !== undefined) });
    const events = await play(runtime);
    assert.deepEqual(events.filter(event => event.type !== 'text' || expected.some(entry => entry.type === 'text')), expected);
    assert.ok(sent(records(), 'session/prompt')[0].params._meta.promptId.startsWith('fn-internet-'));
  }
});

test('Grok is ready only when installed and signed in on a Grok plan', async t => {
  const status = async (detectorItem, options) => setup(t, {}, { detectorItem, ...options }).runtime.status();
  const ready = await status({});
  assert.deepEqual(ready, { id: 'grok-build', name: 'Grok', provider: 'xAI', dataUrl: 'https://x.ai/legal/privacy-policy', ready: true, version: '1.0.93', method: 'subscription', plan: null, versionChecked: false, problem: null });
  assert.match((await status({ method: 'apiKey' })).problem, /API key.*no spending limit/);
  assert.match((await status({ method: 'other' })).problem, /without a Grok plan/);
  assert.match((await status({ signedIn: false, method: null })).problem, /grok login/);
  assert.match((await status({ signedIn: null, method: null })).problem, /Could not read/);
  assert.match((await status({ installed: false, problem: 'not_found' })).problem, /not installed/);
  assert.match((await status({}, { authLink: true })).problem, /linked file/);
  const missing = await new GrokRuntime({ detector: { status: async () => ({ items: [] }), launch: () => null }, workDirectory: '/work', spawn: () => { throw new Error('should not start'); } }).status();
  assert.equal(missing.ready, false);
});

test('a session never starts on an API key, a linked sign-in file, or a CLI that is missing', async t => {
  const { runtime, records } = setup(t, {}, { detectorItem: { method: 'apiKey' } });
  assert.equal((await play(runtime))[0].code, 'refused_start');
  assert.deepEqual(records(), [], 'it never started');
  const linked = setup(t, {}, { authLink: true });
  const events = await play(linked.runtime);
  assert.equal(events[0].code, 'refused_start');
  assert.deepEqual(linked.records(), []);
  const missing = new GrokRuntime({ detector: { status: async () => ({ items: [] }), launch: () => null }, workDirectory: '/work', spawn: () => { throw new Error('should not start'); } });
  assert.deepEqual(await play(missing), [{ type: 'failed', code: 'refused_start', message: 'Grok Build could not be found.' }]);
});

test('models come from initialize alone, and only Grok\'s own are offered', { timeout: 20_000 }, async t => {
  const modelState = { currentModelId: 'grok-4.7', availableModels: [
    { modelId: 'grok-4.7', name: 'Grok 4.7', description: 'Latest' },
    { modelId: 'grok-4.7-build-fast', name: 'Grok 4.7 Fast', description: '' },
    { modelId: 'openrouter-kimi-k3', name: 'Kimi K3', description: 'Runs at another company' },
    { modelId: 'gemini-3-5-flash-direct', name: 'Gemini', description: '' },
  ] };
  const { runtime, records, grokDirectory } = setup(t, { modelState });
  assert.deepEqual(await runtime.models(), [
    { id: 'grok-4.7', name: 'Grok 4.7', description: 'Latest', isDefault: true },
    { id: 'grok-4.7-build-fast', name: 'Grok 4.7 Fast', description: null, isDefault: false },
  ]);
  assert.deepEqual(sent(records(), 'session/new'), [], 'no session, so no model is asked anything');
  assert.deepEqual(readdirSync(grokDirectory), []);
});

test('a chosen model goes in the arguments only when it is one of Grok\'s own', () => {
  assert.deepEqual(grokArguments('grok-4.6'), ['--permission-mode', 'default', '--disable-web-search', 'agent', '--model', 'grok-4.6', '--no-leader', 'stdio']);
  for (const model of ['openrouter-kimi-k3', 'grok-4 --always-approve', '--yolo', null]) assert.ok(!grokArguments(model).includes('--model'), String(model));
});

test('the checks themselves fail closed on missing or odd reports', () => {
  const ok = { info: { agentName: 'fn-internet', cwd: '/work', model: 'grok-4.7', context: { toolDefinitionsCount: 2 } }, commands: { commands: [], tools: ['search_tool', 'use_tool', 'fn-internet__item_read'] }, mcp: { servers: [{ name: 'fn-internet', session: { enabled: true, status: 'ready' } }], sessionMcpResolved: true }, hooks: { hooks: [] } };
  assert.equal(checkGrokSession(ok, { tools: ['item_read'], cwd: '/work' }), null);
  for (const broken of [{ ...ok, info: null }, { ...ok, commands: null }, { ...ok, mcp: null }, { ...ok, hooks: null }, { ...ok, info: { ...ok.info, context: {} } }, { ...ok, mcp: { ...ok.mcp, sessionMcpResolved: false } }, { ...ok, commands: { tools: ['search_tool', 'use_tool', 'fn-internet__other'] } }]) {
    assert.notEqual(checkGrokSession(broken, { tools: ['item_read'], cwd: '/work' }), null, JSON.stringify(broken));
  }
  assert.equal(checkGrokInitialize(null), 'it speaks a version of the agent protocol this app does not know');
  const ours = new Set([grokToolName('item_read')]);
  assert.deepEqual(grokHookDecision({ hookEventName: 'pre_tool_use', toolName: 'search_tool', toolInput: { query: 'x' }, toolInputTruncated: false }, ours), { allow: true, name: 'search_tool' });
  assert.deepEqual(grokHookDecision({ hookEventName: 'pre_tool_use', toolName: grokToolName('item_read'), toolInput: { id: 'x' } }, ours), { allow: false, name: grokToolName('item_read') }, 'a missing truncation flag counts as cut off');
  assert.deepEqual(grokHookDecision({ hookEventName: 'stop' }, ours), { allow: true, name: '' });
  assert.equal(grokToolCallRefusal({ rawInput: { query: 'items' }, title: 'search_tool' }, ours), null);
  assert.equal(grokToolCallRefusal({ rawInput: { file: '/tmp/x.json' } }, ours), 'use_tool with a file');
});

test('explicitly attached images go as ACP image prompt blocks, and fail closed if Grok does not advertise image support', { timeout: 20_000 }, async t => {
  const image = { slot: 'quote-media-0', contentType: 'image/jpeg', data: '/9j/4AAQ' };
  const supported = setup(t, { steps: [chunk('Looks like a poster.')] });
  const ok = await play(supported.runtime, input({ prompt: 'What does it say?', images: [image] }));
  assert.deepEqual(ok, [{ type: 'text', text: 'Looks like a poster.' }]);
  assert.deepEqual(sent(supported.records(), 'session/prompt')[0].params.prompt, [
    { type: 'text', text: 'What does it say?' },
    { type: 'image', data: '/9j/4AAQ', mimeType: 'image/jpeg' },
  ]);

  const unsupported = setup(t, {
    initialize: {
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false },
        mcpCapabilities: { http: true, sse: true },
        _meta: { 'x.ai/hooks': { blockingEvents: ['pre_tool_use', 'stop', 'subagent_stop'], decisions: ['deny', 'block'], stopSignals: ['continue', 'stopReason', 'additionalContext'] } },
      },
    },
    steps: [chunk('should not run')],
  });
  const refused = await play(unsupported.runtime, input({ prompt: 'What does it say?', images: [image] }));
  assert.equal(refused[0].code, 'refused_start');
  assert.match(refused[0].message, /does not support image attachments/);
  assert.deepEqual(sent(unsupported.records(), 'session/prompt'), []);
});
