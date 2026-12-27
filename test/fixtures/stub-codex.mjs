// Stands in for `codex app-server`, with no login and no model. It records how it was started and
// everything it receives beside itself, and plays the turn in scenario.json in the same folder.
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const log = new URL('./stub-codex.log', import.meta.url);
const scenario = JSON.parse(readFileSync(new URL('./scenario.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
appendFileSync(log, `${JSON.stringify({ started: { args, env: process.env, cwd: process.cwd() } })}\n`);

const settings = args.filter((_, index) => args[index - 1] === '-c');
const applied = name => settings.includes(`${name}=false`);
if (Array.isArray(scenario.rejectFeatureFlags)) {
  const rejected = scenario.rejectFeatureFlags.find(name => settings.some(entry => entry.startsWith(`features.${name}=`)));
  if (rejected) {
    process.stderr.write(`Error: unknown configuration field \`features.${rejected}\` for -c/--config.\n`);
    process.exit(1);
  }
}
const servers = scenario.servers ?? [];
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const respond = (id, result) => send({ id, result });

const config = () => ({
  features: Object.fromEntries(settings.filter(entry => entry.startsWith('features.')).map(entry => [entry.slice('features.'.length).split('=')[0], false])),
  mcp_servers: Object.fromEntries(servers.map(name => [name, { enabled: !applied(`mcp_servers.${name}.enabled`) }])),
  // What it was started with, the way Codex reports a setting it was given.
  web_search: settings.find(entry => entry.startsWith('web_search='))?.slice('web_search='.length).replaceAll('"', '') ?? 'disabled', project_doc_max_bytes: 0, history: { persistence: 'none' }, analytics: { enabled: false },
  ...scenario.config,
});
const thread = id => ({ thread: { id, ephemeral: true, path: null }, approvalPolicy: 'untrusted', sandbox: { type: 'readOnly', networkAccess: false }, instructionSources: [], cwd: process.cwd(), ...scenario.thread });

let nextRequest = 1000;
const answers = new Map();
const ask = (method, params) => new Promise(resolve => { const id = nextRequest++; answers.set(id, resolve); send({ id, method, params }); });

async function play() {
  for (const step of scenario.steps ?? []) {
    if (step.notify) send({ method: step.notify, params: step.params ?? {} });
    if (step.ask) await ask(step.ask, step.params ?? {});
    if (step.exit !== undefined) process.exit(step.exit);
    if (step.hang) await new Promise(() => {});
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync(log, `${line}\n`);
  const message = JSON.parse(line);
  if (message.id !== undefined && !message.method) { answers.get(message.id)?.(message); answers.delete(message.id); continue; }
  const { id, method } = message;
  if (id === undefined) continue;
  if (scenario.failStart === method) send({ id, error: { code: -32000, message: 'private detail' } });
  else if (method === 'initialize') respond(id, { userAgent: 'stub', codexHome: '/stub' });
  else if (method === 'config/read') respond(id, { config: config() });
  else if (method === 'experimentalFeature/list') {
    if (Array.isArray(scenario.featurePages)) {
      const idx = message.params?.cursor ? Number(message.params.cursor) : 0;
      const page = scenario.featurePages[idx] ?? [];
      respond(id, { data: page, nextCursor: idx + 1 < scenario.featurePages.length ? String(idx + 1) : null });
    } else {
      respond(id, { data: scenario.features ?? [{ name: 'code_mode_host', stage: 'stable', enabled: true }, { name: 'collaboration_modes', stage: 'removed', enabled: true }, { name: 'unreleased', stage: 'beta', enabled: false }] });
    }
  }
  else if (method === 'model/list') respond(id, { data: scenario.models ?? [] });
  else if (method === 'account/read' && scenario.hangAccount) { /* Never answers. */ }
  else if (method === 'account/read') respond(id, { account: scenario.account ?? { type: 'chatgpt', email: 'stand-in@example.com', planType: 'plus' }, requiresOpenaiAuth: true });
  else if (method === 'thread/start') respond(id, thread('thread-1'));
  else if (method === 'mcpServerStatus/list') respond(id, { data: scenario.mcpStatus ?? servers.map(name => ({ name, runtimeStatus: 'disabled' })) });
  else if (method === 'turn/start') { respond(id, { turn: { id: 'turn-1', status: 'inProgress' } }); void play(); }
  else if (method === 'turn/interrupt') respond(id, {});
  else send({ id, error: { code: -32601, message: 'unknown' } });
}
