// Stands in for `grok agent stdio`, with no login and no model. It records how it was started and everything it receives
// beside itself, opens the session's MCP server the way Grok does, answers the session reports, and plays the turn in
// scenario.json in the same folder.
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const log = new URL('./stub-grok.log', import.meta.url);
const scenario = JSON.parse(readFileSync(new URL('./scenario.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
appendFileSync(log, `${JSON.stringify({ started: { args, env: process.env, cwd: process.cwd() } })}\n`);

const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const respond = (id, result) => send({ id, result });
let nextRequest = 1000;
const answers = new Map();
const ask = (method, params) => new Promise(resolve => { const id = nextRequest++; answers.set(id, resolve); send({ id, method, params }); });

let sessionId = null;
let serverId = null;
let tools = [];
let profile = null;
let promptRequest = null;
let promptId = null;
// A step can name this prompt's ID, which only the runtime knows, as "$prompt".
const withPrompt = params => JSON.parse(JSON.stringify(params ?? {}).replaceAll('"$prompt"', JSON.stringify(promptId)));

const initialize = () => ({
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, mcpCapabilities: { http: true, sse: true }, _meta: { 'x.ai/hooks': { blockingEvents: ['pre_tool_use', 'stop', 'subagent_stop'], decisions: ['deny', 'block'], stopSignals: ['continue', 'stopReason', 'additionalContext'] } } },
  authMethods: [{ id: 'cached_token', name: 'cached_token' }],
  _meta: { 'x.ai/mcp/sdk': true, agentVersion: '1.0.93', modelState: scenario.modelState ?? { currentModelId: 'grok-4.7', availableModels: [] } },
  ...scenario.initialize,
});
const reports = () => ({
  info: { result: { sessionId, cwd: process.cwd(), agentName: profile?.name, model: 'grok-4.7', context: { toolDefinitionsCount: 2 }, ...scenario.info } },
  commands: { commands: [{ name: 'compact', input: null }, { name: 'code-review', input: null, _meta: { scope: 'bundled' } }], tools: ['search_tool', 'use_tool', ...tools.map(tool => `fn-internet__${tool.name}`)], ...scenario.commands },
  mcp: { result: { servers: [{ name: 'fn-internet', source: 'local', type: 'stdio', command: '', session: { enabled: true, status: scenario.neverReady ? 'initializing' : 'ready', tools: tools.map(tool => ({ name: tool.name, enabled: true })) } }, ...(scenario.otherServers ?? [])], sessionMcpResolved: true } },
  hooks: { result: { hooks: scenario.hooks ?? [], projectTrusted: true } },
});

async function openServer() {
  if (!serverId) return;
  if (scenario.toolsBeforePrompt) await ask('_x.ai/mcp/sdk_call', { serverId, message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'item_read', arguments: { id: 'early' } } } });
  await ask('_x.ai/mcp/sdk_call', { serverId, message: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } } });
  const listed = await ask('_x.ai/mcp/sdk_call', { serverId, message: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} } });
  tools = listed?.result?.result?.tools ?? [];
  if (!scenario.neverReady) send({ method: '_x.ai/mcp/server_status', params: { sessionId, name: 'fn-internet', source: 'local', status: 'ready', reason: null, tools: null } });
}

async function play() {
  for (const step of scenario.steps ?? []) {
    if (step.notify) send({ method: step.notify, params: { sessionId, ...withPrompt(step.params) } });
    if (step.ask) {
      const params = step.ask === '_x.ai/mcp/sdk_call' ? { serverId: step.serverId ?? serverId, message: step.message } : { sessionId, ...step.params };
      await ask(step.ask, params);
    }
    if (step.exit !== undefined) process.exit(step.exit);
    if (step.hang) await new Promise(() => {});
  }
  if (scenario.fail) send({ id: promptRequest, error: scenario.fail });
  else if (!scenario.noAnswer) respond(promptRequest, { stopReason: scenario.stopReason ?? 'end_turn' });
}

for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync(log, `${line}\n`);
  const message = JSON.parse(line);
  if (message.id !== undefined && !message.method) { answers.get(message.id)?.(message); answers.delete(message.id); continue; }
  const { id, method, params } = message;
  if (method === 'session/cancel') { if (promptRequest !== null) respond(promptRequest, { stopReason: 'cancelled' }); continue; }
  if (id === undefined) continue;
  const all = reports();
  if (method === 'initialize') respond(id, initialize());
  else if (method === 'session/new' && scenario.signedOut) send({ id, error: { code: -32000, message: 'Authentication required' } });
  else if (method === 'session/new') {
    sessionId = 'session-1';
    profile = scenario.profileIgnored ? { name: 'grok-build' } : params?._meta?.agentProfile;
    serverId = params?._meta?.['x.ai/mcp/servers']?.[0]?.serverId ?? null;
    respond(id, { sessionId, _meta: { currentWorkingDirectory: process.cwd(), 'x.ai/sessionDetail': { sessionId, cwd: process.cwd(), currentModelId: 'grok-4.7' } } });
    void openServer();
  } else if (method === '_x.ai/session/info') respond(id, all.info);
  else if (method === '_x.ai/commands/list') respond(id, all.commands);
  else if (method === '_x.ai/mcp/list') respond(id, all.mcp);
  else if (method === '_x.ai/hooks/list') respond(id, all.hooks);
  else if (method === 'session/prompt') { promptRequest = id; promptId = params?._meta?.promptId ?? null; void play(); }
  else send({ id, error: { code: -32601, message: 'Method not found' } });
}
