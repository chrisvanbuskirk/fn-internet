import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { CODEX_FEATURES_OFF, CodexRuntime, checkCodexConfig, checkCodexThread, codexArguments } from '../dist/core/agent-codex.js';

const stubPath = fileURLToPath(new URL('./fixtures/stub-codex.mjs', import.meta.url));
const tools = [
  { name: 'item_read', description: 'Read an item', inputSchema: z.strictObject({ id: z.string() }), jsonSchema: { type: 'object', properties: { id: { type: 'string' } } }, confirm: 'none' },
];

function setup(t, scenario = {}, { detectorItem = {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-codex-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const bin = join(dir, 'bin');
  const work = join(dir, 'empty');
  mkdirSync(bin);
  mkdirSync(work);
  copyFileSync(stubPath, join(bin, 'stub-codex.mjs'));
  writeFileSync(join(bin, 'scenario.json'), JSON.stringify(scenario));
  const item = { id: 'codex', installed: true, path: '/opt/codex', version: '0.162.1', signedIn: true, method: 'subscription', plan: null, problem: null, ...detectorItem };
  const environment = { PATH: '/usr/bin', HOME: dir, NO_COLOR: '1', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  const detector = { status: async () => ({ items: [item] }), launch: () => ({ path: '/opt/codex', environment }) };
  const children = [];
  const runStub = (path, args, options) => {
    assert.equal(path, '/opt/codex', 'it runs the program detection found');
    const child = spawn(process.execPath, [join(bin, 'stub-codex.mjs'), ...args], options);
    children.push(child);
    return child;
  };
  const runtime = new CodexRuntime({ detector, workDirectory: work, appVersion: '1.2.3', spawn: runStub });
  const records = () => readFileSync(join(bin, 'stub-codex.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { runtime, records, work, children };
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

const done = { notify: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } } };
const item = (type, extra = {}) => ({ notify: 'item/started', params: { item: { type, id: 'i', ...extra } } });
const delta = text => ({ notify: 'item/agentMessage/delta', params: { delta: text } });
const methods = (records, method) => records.filter(record => record.method === method);

/** Plays a turn that never ends by itself until Codex has been asked for it, however long a busy machine takes to get there. */
async function playUntilAsked(runtime, records, model = null) {
  const asked = () => { try { return methods(records(), 'turn/start').length; } catch { return 0; } };
  const before = asked();
  const stop = new AbortController();
  const playing = play(runtime, input({ model }), stop.signal);
  for (const until = Date.now() + 15_000; asked() === before && Date.now() < until;) await new Promise(next => setTimeout(next, 20));
  stop.abort();
  await playing;
}

test('a session starts with exact settings, a clean environment, and the question on stdin only', { timeout: 20_000 }, async t => {
  const { runtime, records, work } = setup(t, { steps: [item('agentMessage'), delta('Stub answer.'), done] });
  const events = await play(runtime);
  assert.deepEqual(events, [{ type: 'text', text: 'Stub answer.' }]);
  const logged = records();
  const { started } = logged.find(record => record.started);
  assert.equal(started.args[0], 'app-server');
  const settings = started.args.filter((_, index) => started.args[index - 1] === '-c');
  for (const name of CODEX_FEATURES_OFF) assert.ok(settings.includes(`features.${name}=false`), name);
  for (const setting of ['web_search="disabled"', 'project_doc_max_bytes=0', 'history.persistence="none"', 'analytics.enabled=false']) assert.ok(settings.includes(setting), setting);
  assert.ok(!settings.includes('features.code_mode_host=false'), 'dynamic tools run through it');
  assert.equal(realpathSync(started.cwd), realpathSync(work));
  assert.deepEqual(readdirSync(work), []);
  assert.ok(!JSON.stringify(started.args).includes('A private question'));
  for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY']) assert.equal(started.env[key], undefined, key);
  const [threadStart] = methods(logged, 'thread/start');
  const { dynamicTools, ...params } = threadStart.params;
  assert.deepEqual(params, { cwd: work, sandbox: 'read-only', approvalPolicy: 'untrusted', ephemeral: true, developerInstructions: 'Fixed instructions.' });
  assert.deepEqual(dynamicTools, [{ type: 'function', name: 'item_read', description: 'Read an item', inputSchema: tools[0].jsonSchema }]);
  const [turnStart] = methods(logged, 'turn/start');
  assert.deepEqual(turnStart.params.input, [{ type: 'text', text: 'A private question', text_elements: [] }]);
  assert.deepEqual(methods(logged, 'initialize')[0].params.clientInfo, { name: 'fn_internet', title: 'fn internet', version: '1.2.3' });
});

test('the person\'s MCP servers are read by name, then each is turned off before anything runs', { timeout: 20_000 }, async t => {
  const { runtime, records } = setup(t, { servers: ['playwright', 'my-server_2'], steps: [done] });
  assert.deepEqual(await play(runtime), []);
  const starts = records().filter(record => record.started).map(record => record.started.args);
  assert.equal(starts.length, 2, 'one start to read names, one to run');
  assert.ok(!starts[0].some(arg => arg.startsWith('mcp_servers.')));
  for (const setting of ['mcp_servers.playwright.enabled=false', 'mcp_servers.my-server_2.enabled=false']) assert.ok(starts[1].includes(setting), setting);
  assert.equal(methods(records(), 'turn/start').length, 1);
  const [status] = methods(records(), 'mcpServerStatus/list');
  assert.equal(status.params.threadId, 'thread-1');
});

test('a session that fails its start-up check asks the model nothing', { timeout: 60_000 }, async t => {
  const cases = [
    [{ config: { features: { shell_tool: true } } }, /shell_tool/],
    [{ features: [{ name: 'brand_new_tool', stage: 'stable', enabled: true }] }, /has not reviewed \(brand_new_tool\)/],
    [{ config: { web_search: 'live' } }, /web search/],
    [{ config: { project_doc_max_bytes: 32768 } }, /project instructions/],
    [{ config: { history: { persistence: 'save-all' } } }, /history/],
    [{ config: { analytics: { enabled: true } } }, /analytics/],
    [{ config: { mcp_servers: { planted: { enabled: true } } } }, /MCP servers is still on/],
    [{ thread: { approvalPolicy: 'never' } }, /asking before acting/],
    [{ thread: { sandbox: { type: 'dangerFullAccess' } } }, /read-only sandbox/],
    [{ thread: { sandbox: { type: 'readOnly', networkAccess: true } } }, /read-only sandbox/],
    [{ thread: { instructionSources: ['/work/AGENTS.md'] } }, /instructions from a file/],
    [{ thread: { thread: { id: 'thread-1', ephemeral: false, path: '/saved' } } }, /save the conversation/],
    [{ thread: { cwd: '/somewhere/else' } }, /working folder/],
    [{ mcpStatus: [{ name: 'planted', runtimeStatus: 'running' }] }, /MCP servers is running/],
    [{ servers: ['has.dot'] }, /cannot be turned off/],
  ];
  for (const [scenario, message] of cases) {
    const { runtime, records } = setup(t, { steps: [delta('Too late.'), done], ...scenario });
    const events = await play(runtime);
    assert.equal(events.length, 1, JSON.stringify(scenario));
    assert.equal(events[0].code, 'refused_start');
    assert.match(events[0].message, message);
    assert.equal(methods(records(), 'turn/start').length, 0, JSON.stringify(scenario));
  }
});

test('the checks accept what a good session reports', () => {
  assert.equal(checkCodexConfig({ features: { shell_tool: false, personality: true }, mcp_servers: { a: { enabled: false } }, web_search: 'disabled', project_doc_max_bytes: 0, history: { persistence: 'none' }, analytics: { enabled: false } }, [{ name: 'code_mode_host', stage: 'stable', enabled: true }, { name: 'old', stage: 'removed', enabled: true }, { name: 'off', stage: 'beta', enabled: false }]), null);
  assert.equal(checkCodexThread({ approvalPolicy: 'untrusted', sandbox: { type: 'readOnly', networkAccess: false }, instructionSources: [], cwd: '/work', thread: { ephemeral: true, path: null } }, '/work'), null);
  assert.deepEqual(codexArguments(['a']).slice(-2), ['-c', 'mcp_servers.a.enabled=false']);
});

test('a tool call reaches the handed-in function, and its result goes back as JSON', { timeout: 20_000 }, async t => {
  const { runtime, records } = setup(t, { steps: [
    item('agentMessage'), delta('Looking.'), item('dynamicToolCall', { tool: 'item_read' }),
    { ask: 'item/tool/call', params: { threadId: 'thread-1', turnId: 'turn-1', callId: 'c', namespace: null, tool: 'item_read', arguments: { id: 'abc', extra: 'kept for the gate to refuse' } } },
    item('reasoning'), item('agentMessage'), delta('Done.'), done,
  ] });
  const turnInput = input();
  const events = await play(runtime, turnInput);
  assert.deepEqual(events.map(event => event.text).join(''), 'Looking.\n\nDone.');
  assert.deepEqual(turnInput.calls, [['item_read', { id: 'abc', extra: 'kept for the gate to refuse' }]]);
  const answer = records().find(record => record.id === 1000 && record.result);
  assert.deepEqual(answer.result, { success: true, contentItems: [{ type: 'inputText', text: '{"status":"ok","data":"stored text"}' }] });
});

test('a refused or pending tool result still reaches the model, marked by success', { timeout: 20_000 }, async t => {
  const { runtime, records } = setup(t, { steps: [{ ask: 'item/tool/call', params: { namespace: null, tool: 'item_read', arguments: {} } }, { ask: 'item/tool/call', params: { namespace: null, tool: 'item_read', arguments: {} } }, done] });
  const results = [{ status: 'refused', reason: 'No.' }, { status: 'pending', note: 'Waiting.' }];
  await play(runtime, input({ callTool: async () => results.shift() }));
  const answers = records().filter(record => record.result?.contentItems).map(record => record.result.success);
  assert.deepEqual(answers, [false, true]);
});

test('anything that is not ours stops the turn, and no approval is ever given', { timeout: 60_000 }, async t => {
  for (const [step, name] of [
    [item('commandExecution'), 'commandExecution'],
    [item('fileChange'), 'fileChange'],
    [item('webSearch'), 'webSearch'],
    [item('mcpToolCall', { tool: 'list_mcp_resources' }), 'list_mcp_resources'],
    [item('collabAgentToolCall', { tool: 'spawn_agent' }), 'spawn_agent'],
    [item('imageGeneration'), 'imageGeneration'],
    [item('somethingNew'), 'somethingNew'],
    [item('dynamicToolCall', { tool: 'not_ours' }), 'not_ours'],
    [{ ask: 'item/tool/call', params: { namespace: null, tool: 'not_ours', arguments: {} } }, 'not_ours'],
    [{ ask: 'item/tool/call', params: { namespace: 'other', tool: 'item_read', arguments: {} } }, 'item_read'],
    [{ ask: 'item/commandExecution/requestApproval', params: { command: 'rm -rf /' } }, 'item/commandExecution/requestApproval'],
    [{ ask: 'item/fileChange/requestApproval' }, 'item/fileChange/requestApproval'],
    [{ ask: 'item/permissions/requestApproval' }, 'item/permissions/requestApproval'],
    [{ ask: 'item/tool/requestUserInput' }, 'item/tool/requestUserInput'],
    [{ ask: 'mcpServer/elicitation/request' }, 'mcpServer/elicitation/request'],
    [{ ask: 'applyPatchApproval' }, 'applyPatchApproval'],
    [{ ask: 'execCommandApproval' }, 'execCommandApproval'],
  ]) {
    const { runtime, records } = setup(t, { steps: [step, delta('After.'), done] });
    const turnInput = input();
    const events = await play(runtime, turnInput);
    assert.deepEqual(events, [{ type: 'foreign_tool', name }], JSON.stringify(step));
    assert.equal(turnInput.calls.length, 0);
    const answers = records().filter(record => record.id === 1000 && record.result);
    for (const { result } of answers) assert.ok(!['approved', 'accept', 'acceptForSession', 'approved_for_session'].includes(result.decision), JSON.stringify(result));
    for (const { result } of answers) if (result.decision) assert.ok(['decline', 'denied'].includes(result.decision));
  }
});

test('reasoning, retries and tokens are reported, and nothing the model reasoned', { timeout: 20_000 }, async t => {
  const usage = (inputTokens, outputTokens) => ({ notify: 'thread/tokenUsage/updated', params: { threadId: 'thread-1', turnId: 'turn-1', tokenUsage: { total: { totalTokens: inputTokens + outputTokens, inputTokens, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens, reasoningOutputTokens: 0 }, last: { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }, modelContextWindow: null } } });
  const { runtime } = setup(t, { steps: [
    { notify: 'error', params: { error: { message: 'private detail' }, willRetry: true, threadId: 'thread-1', turnId: 'turn-1' } },
    { notify: 'error', params: { error: { message: 'private detail' }, willRetry: true, threadId: 'thread-1', turnId: 'turn-1' } },
    item('reasoning', { summary: [], content: [] }),
    { notify: 'item/reasoning/summaryTextDelta', params: { itemId: 'i', delta: 'private reasoning', summaryIndex: 0 } },
    { notify: 'item/reasoning/textDelta', params: { itemId: 'i', delta: 'private reasoning', contentIndex: 0 } },
    usage(1_000, 20),
    item('agentMessage'), delta('Done.'),
    usage(2_500, 60),
    done,
  ] });
  const events = await play(runtime);
  assert.deepEqual(events, [
    { type: 'retrying', attempt: 1 }, { type: 'retrying', attempt: 2 },
    { type: 'thinking' }, { type: 'thinking' }, { type: 'thinking' },
    { type: 'usage', inputTokens: 1_000, outputTokens: 20 },
    { type: 'text', text: 'Done.' },
    { type: 'usage', inputTokens: 2_500, outputTokens: 60 },
  ]);
  assert.ok(!JSON.stringify(events).includes('private'));
});

test('errors are reported in plain words, with nothing from the program', { timeout: 60_000 }, async t => {
  const failed = (codexErrorInfo, message = 'private detail') => ({ notify: 'turn/completed', params: { turn: { id: 'turn-1', status: 'failed', error: { message, codexErrorInfo } } } });
  for (const [steps, code, text] of [
    [[failed('usageLimitExceeded')], 'usage_limit', /usage limit/],
    [[failed('rateLimitExceeded')], 'usage_limit', /usage limit/],
    [[failed('unauthorized')], 'runtime_failed', /codex login/],
    [[failed('internalServerError')], 'runtime_failed', /stopped unexpectedly/],
    [[{ notify: 'error', params: { error: { message: 'private detail', codexErrorInfo: 'usageLimitExceeded' }, willRetry: false } }], 'usage_limit', /usage limit/],
    [[{ exit: 3 }], 'runtime_failed', /stopped unexpectedly/],
  ]) {
    const { runtime } = setup(t, { steps });
    const events = await play(runtime);
    assert.equal(events.length, 1, JSON.stringify(steps));
    assert.equal(events[0].code, code);
    assert.match(events[0].message, text);
    assert.ok(!JSON.stringify(events).includes('private detail'));
  }
  const { runtime: retrying } = setup(t, { steps: [{ notify: 'error', params: { error: { message: 'private detail' }, willRetry: true } }, delta('Recovered.'), done] });
  assert.deepEqual(await play(retrying), [{ type: 'retrying', attempt: 1 }, { type: 'text', text: 'Recovered.' }], 'a retry says only that it happened');
  const { runtime: refusing } = setup(t, { failStart: 'thread/start' });
  const refused = await play(refusing);
  assert.equal(refused[0].code, 'runtime_failed');
  assert.ok(!JSON.stringify(refused).includes('private detail'));
});

test('stopping a turn ends the program, and is not an error', { timeout: 20_000 }, async t => {
  const { runtime, children } = setup(t, { steps: [delta('Thinking.'), { hang: true }] });
  const controller = new AbortController();
  const events = [];
  for await (const event of runtime.turn(input(), controller.signal)) {
    events.push(event);
    controller.abort();
  }
  assert.deepEqual(events, [{ type: 'text', text: 'Thinking.' }]);
  const running = () => children.filter(child => child.exitCode === null && child.signalCode === null).length;
  for (let tries = 0; tries < 100 && running(); tries++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(running(), 0, 'the program ended');
});

test('readiness follows what detection found, and an API key is not run', async t => {
  const status = detectorItem => setup(t, {}, { detectorItem }).runtime.status();
  const ready = await status({});
  assert.deepEqual(ready, { id: 'codex', name: 'Codex', provider: 'OpenAI', dataUrl: 'https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance', ready: true, version: '0.162.1', method: 'subscription', plan: null, versionChecked: false, problem: null });
  for (const [change, problem] of [
    [{ installed: false, problem: 'not_found', signedIn: null }, /not installed/],
    [{ problem: 'timed_out', signedIn: null }, /could not be run/],
    [{ signedIn: false }, /codex login/],
    [{ signedIn: null }, /Could not read/],
    [{ method: 'apiKey' }, /no spending limit/],
  ]) {
    const result = await status(change);
    assert.equal(result.ready, false);
    assert.match(result.problem, problem);
  }
});

test('without a program to run, a turn fails before anything starts', async () => {
  const runtime = new CodexRuntime({ detector: { status: async () => ({ items: [] }), launch: () => null }, workDirectory: '/work', spawn: () => { throw new Error('should not start'); } });
  const events = await play(runtime);
  assert.equal(events[0].code, 'refused_start');
});

const codexModel = (model, overrides = {}) => ({ id: model, model, displayName: model.toUpperCase(), description: `About ${model}`, hidden: false, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }], ...overrides });

test('listing models starts no thread, and reads the plan but never the address', async t => {
  const { runtime, records } = setup(t, { models: [codexModel('gpt-a', { isDefault: true }), codexModel('gpt-b'), codexModel('gpt-hidden', { hidden: true })] });
  assert.equal((await runtime.status()).plan, null);
  assert.deepEqual(await runtime.models(), [
    { id: 'gpt-a', name: 'GPT-A', description: 'About gpt-a', isDefault: true },
    { id: 'gpt-b', name: 'GPT-B', description: 'About gpt-b', isDefault: false },
  ]);
  const log = JSON.stringify(records());
  assert.ok(!log.includes('thread/start') && !log.includes('turn/start'), 'no model was asked anything');
  assert.equal((await runtime.status()).plan, 'plus');
  assert.ok(!JSON.stringify(await runtime.status()).includes('stand-in@example.com'));
});

test('a chosen model reaches the thread, with an effort it takes', async t => {
  const { runtime, records } = setup(t, { models: [codexModel('gpt-a'), codexModel('gpt-picky', { defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] })], script: [] });
  await runtime.models();
  const params = method => records().filter(record => record.method === method).at(-1)?.params;
  await playUntilAsked(runtime, records, 'gpt-picky');
  assert.equal(params('thread/start').model, 'gpt-picky');
  assert.equal(params('turn/start').effort, 'high');

  await playUntilAsked(runtime, records);
  assert.equal(params('thread/start').model, undefined, 'with no setting and no listed default, the CLI chooses');
  assert.equal(params('turn/start').effort, 'medium');
});

test('the features Codex 0.167.1 and 0.172.0 turn on are asked off by name, and the check passes only once they are', () => {
  const added = ['api_key_cyber_access_programs', 'bedrock_setup_wizard', 'cli_daybreak', 'code_mode_interrupt', 'deferred_tool_world_state', 'incremental_tools',
    'mcp_oauth_refresh_coordination', 'plugin_discovery_prefetch', 'prediction_preserve_parent_tools', 'reasoning_effort_override',
    'tui_workspace', 'untrusted_as_tool_output', 'code_mode_host_output_truncation', 'mcp_lazy_stdio_startup', 'incremental_tools_legacy',
    'incremental_tools_legacy_gcp', 'unified_image_budget', 'guardian_include_additional_context', 'retain_client_tool_outputs'];
  const settings = codexArguments().filter((_, index, args) => args[index - 1] === '-c');
  for (const name of added) assert.ok(settings.includes(`features.${name}=false`), name);
  const config = { features: Object.fromEntries(CODEX_FEATURES_OFF.map(name => [name, false])), mcp_servers: {}, web_search: 'disabled', project_doc_max_bytes: 0, history: { persistence: 'none' }, analytics: { enabled: false } };
  // As 0.167.1 reports them: on by itself, off once it's started with these settings.
  const reported = enabled => added.map(name => ({ name, stage: 'stable', enabled }));
  assert.equal(checkCodexConfig(config, reported(false)), null);
  assert.match(checkCodexConfig(config, reported(true)), /not reviewed \(api_key_cyber_access_programs\)/, 'one that stays on still stops the session');
});

test('Default runs a model this Codex lists: the one its settings name, or else its own default', async t => {
  const models = [codexModel('gpt-old', { isDefault: true }), codexModel('gpt-new', { defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] })];
  const run = async (runtime, records) => {
    await playUntilAsked(runtime, records);
    const params = method => records().filter(record => record.method === method).at(-1)?.params;
    return { model: params('thread/start').model, effort: params('turn/start').effort };
  };

  // Settings written for a newer Codex can name a model this one doesn't know, and left to choose, it would fail every answer.
  const stale = setup(t, { models, config: { model: 'gpt-newer' }, script: [] });
  assert.deepEqual(await run(stale.runtime, stale.records), { model: 'gpt-old', effort: 'medium' }, 'without listing models first');
  assert.deepEqual((await stale.runtime.models()).filter(model => model.isDefault).map(model => model.id), ['gpt-old'], 'the menu shows what runs');

  const chosen = setup(t, { models, config: { model: 'gpt-new' }, script: [] });
  assert.deepEqual((await chosen.runtime.models()).filter(model => model.isDefault).map(model => model.id), ['gpt-new']);
  assert.deepEqual(await run(chosen.runtime, chosen.records), { model: 'gpt-new', effort: 'high' });
  const picked = chosen.records();
  assert.ok(!picked.some(record => record.method === 'model/list' && record.params?.includeHidden), 'a hidden model is never the default');
});

test('a slow plan read can\'t hold up the list, and the default model gets an effort it takes', async t => {
  const { runtime, records } = setup(t, { hangAccount: true, models: [codexModel('gpt-picky', { isDefault: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] })] });
  const started = Date.now();
  assert.equal((await runtime.models()).length, 1);
  assert.ok(Date.now() - started < 8_000, `${Date.now() - started} ms`);
  await playUntilAsked(runtime, records);
  assert.equal(methods(records(), 'turn/start').at(-1).params.effort, 'high');
});

test('explicitly attached images go inline on turn/start as data URIs with view_image still off', { timeout: 20_000 }, async t => {
  const image = { slot: 'image', contentType: 'image/webp', data: 'UklGRh4AAABXRUJQ' };
  const { runtime, records, work } = setup(t, {
    steps: [item('agentMessage'), delta('Read the chart.'), done],
  });
  const events = await play(runtime, input({ prompt: 'Inspect this chart.', images: [image] }));
  assert.deepEqual(events, [{ type: 'text', text: 'Read the chart.' }]);
  const start = records().filter(record => record.method === 'turn/start').at(-1).params;
  assert.deepEqual(start.input, [
    { type: 'text', text: 'Inspect this chart.', text_elements: [] },
    { type: 'image', url: 'data:image/webp;base64,UklGRh4AAABXRUJQ' },
  ]);
  assert.ok(CODEX_FEATURES_OFF.includes('view_image'));
  assert.deepEqual(readdirSync(work), [], 'no temp image files are written into the working directory');

  // Models that explicitly advertise text-only inputModalities refuse image turns cleanly before turn/start.
  const textOnly = setup(t, {
    models: [codexModel('gpt-text-only', { isDefault: true, inputModalities: ['text'] })],
    steps: [done],
  });
  const refused = await play(textOnly.runtime, input({ prompt: 'Inspect this chart.', images: [image] }));
  assert.equal(refused[0].code, 'refused_start');
  assert.match(refused[0].message, /does not support image attachments/);
  assert.equal(methods(textOnly.records(), 'turn/start').length, 0);
});

test('a plan name with digits is kept', async t => {
  const { runtime } = setup(t, { account: { type: 'chatgpt', email: 'stand-in@example.com', planType: 'ent26' }, models: [codexModel('gpt-a')] });
  await runtime.models();
  assert.equal((await runtime.status()).plan, 'ent26');
});

test('a newer Codex that rejects a retired feature flag (like 0.180.0) probes known flags, omits only the retired one, and disables every active off-flag', { timeout: 20_000 }, async t => {
  const supported = CODEX_FEATURES_OFF.filter(name => name !== 'incremental_tools_legacy_gcp');
  const reportedFeatures = [
    { name: 'code_mode_host', stage: 'stable', enabled: true },
    ...supported.map(name => ({ name, stage: 'stable', enabled: false })),
  ];
  const { runtime, records } = setup(t, {
    rejectFeatureFlags: ['incremental_tools_legacy_gcp'],
    features: reportedFeatures,
    steps: [item('agentMessage'), delta('0.180.0 works.'), done],
  }, { detectorItem: { version: '0.180.0' } });

  const events = await play(runtime);
  assert.deepEqual(events, [{ type: 'text', text: '0.180.0 works.' }]);

  // The session start must omit the retired flag while explicitly disabling statsig_gates and incremental_exec_tools.
  const starts = records().filter(record => record.started).map(record => record.started.args);
  const finalSettings = starts.at(-1).filter((_, index, arr) => arr[index - 1] === '-c');
  assert.equal(finalSettings.includes('features.incremental_tools_legacy_gcp=false'), false);
  assert.equal(finalSettings.includes('features.statsig_gates=false'), true);
  assert.equal(finalSettings.includes('features.incremental_exec_tools=false'), true);
});

test('Codex feature probe paginates experimentalFeature/list across cursors', { timeout: 20_000 }, async t => {
  const supported = CODEX_FEATURES_OFF.filter(name => name !== 'incremental_tools_legacy_gcp');
  const mid = Math.ceil(supported.length / 2);
  const page0 = supported.slice(0, mid).map(name => ({ name, stage: 'stable', enabled: false }));
  const page1 = supported.slice(mid).map(name => ({ name, stage: 'stable', enabled: false }));
  const { runtime, records } = setup(t, {
    rejectFeatureFlags: ['incremental_tools_legacy_gcp'],
    featurePages: [page0, page1],
    steps: [item('agentMessage'), delta('Paginated probe works.'), done],
  }, { detectorItem: { version: '0.181.0' } });

  const events = await play(runtime);
  assert.deepEqual(events, [{ type: 'text', text: 'Paginated probe works.' }]);
  const featureReads = records().filter(record => record.method === 'experimentalFeature/list');
  assert.ok(featureReads.length >= 2, 'followed nextCursor across multiple experimentalFeature/list pages');
  const starts = records().filter(record => record.started).map(record => record.started.args);
  const finalSettings = starts.at(-1).filter((_, index, arr) => arr[index - 1] === '-c');
  assert.equal(finalSettings.includes('features.incremental_tools_legacy_gcp=false'), false);
  assert.equal(finalSettings.includes('features.statsig_gates=false'), true);
  assert.equal(finalSettings.includes('features.incremental_exec_tools=false'), true);
});

test('Codex session validation checks all experimentalFeature/list pages and rejects live API-key sign-in', { timeout: 20_000 }, async t => {
  const supported = CODEX_FEATURES_OFF.filter(name => name !== 'incremental_tools_legacy_gcp');
  const page0 = supported.map(name => ({ name, stage: 'stable', enabled: false }));
  const page1 = [{ name: 'unreviewed_dangerous_beta_feature', stage: 'beta', enabled: true }];
  const { runtime } = setup(t, {
    rejectFeatureFlags: ['incremental_tools_legacy_gcp'],
    featurePages: [page0, page1],
    steps: [item('agentMessage'), delta('SHOULD NOT RUN'), done],
  }, { detectorItem: { version: '0.181.0' } });

  const events = await play(runtime);
  assert.equal(events.some(e => e.type === 'text'), false, 'unreviewed enabled feature on page 2 must block turn/start');
  assert.equal(events.at(-1)?.type, 'failed');
  assert.match(events.at(-1)?.message ?? '', /unreviewed_dangerous_beta_feature/);

  // Live account/read returning apiKey refuses to start a Codex turn even if cached detector status still said subscription.
  const { runtime: apiKeyRt } = setup(t, {
    account: { type: 'apiKey' },
    steps: [item('agentMessage'), delta('SHOULD NOT RUN'), done],
  });
  const keyEvents = await play(apiKeyRt);
  assert.equal(keyEvents.some(e => e.type === 'text'), false);
  assert.equal(keyEvents.at(-1)?.type, 'failed');
  assert.match(keyEvents.at(-1)?.message ?? '', /API key/);
});
