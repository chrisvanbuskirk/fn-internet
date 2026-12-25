import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Agent, createAgentToken } from '../dist/core/agent.js';
import {
  compactLocalSystem,
  isLocalOrPrivateIp,
  LocalModelRuntime,
  parseLocalModelUrl,
  resolveLocalCandidates,
  selectLocalTools,
  ThinkFilter,
} from '../dist/core/agent-local.js';
import { InternetService } from '../dist/core/service.js';
import { createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

function makeService(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-local-model-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rss = {
    id: 'rss',
    name: 'Websites',
    description: 'Web feeds',
    normalizeConfig: config => config,
    fetch: async () => ({ items: [] }),
  };
  const service = new InternetService(dir, [rss]);
  t.after(() => service.close());
  return service;
}

test('isLocalOrPrivateIp and parseLocalModelUrl allow local, LAN, and Tailscale while blocking public and metadata addresses', async () => {
  for (const ip of ['127.0.0.1', '::1', '10.0.0.5', '172.16.4.2', '192.168.1.50', '100.64.0.1', '100.115.92.10', 'fd7a:115c:a1e0::1']) {
    assert.equal(isLocalOrPrivateIp(ip), true, `expected ${ip} to be allowed`);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '169.254.169.254', 'fe80::1', '0.0.0.0', '224.0.0.1']) {
    assert.equal(isLocalOrPrivateIp(ip), false, `expected ${ip} to be blocked`);
  }

  assert.equal(parseLocalModelUrl('https://chriss-macbook-pro.tail98c6a0.ts.net/v1').href, 'https://chriss-macbook-pro.tail98c6a0.ts.net/v1');
  assert.equal(parseLocalModelUrl('http://127.0.0.1:1234').href, 'http://127.0.0.1:1234/v1');
  assert.equal(parseLocalModelUrl('http://127.0.0.1:1234/v1/chat/completions').href, 'http://127.0.0.1:1234/v1');
  assert.equal(parseLocalModelUrl('http://127.0.0.1:1234/v1/models/').href, 'http://127.0.0.1:1234/v1');
  assert.equal(parseLocalModelUrl('http://100.80.1.2:11434/').href, 'http://100.80.1.2:11434/v1');

  for (const bad of [
    '',
    'ftp://127.0.0.1:1234/v1',
    'http://user:pass@127.0.0.1:1234/v1',
    'http://127.0.0.1:1234/v1?foo=bar',
    'http://127.0.0.1:1234/v1#frag',
    'https://8.8.8.8/v1',
    'http://169.254.169.254/latest/meta-data',
  ]) {
    assert.throws(() => parseLocalModelUrl(bad), `expected ${bad} to be rejected`);
  }

  const tailscale = await resolveLocalCandidates(
    'chriss-macbook-pro.tail98c6a0.ts.net',
    AbortSignal.timeout(5_000),
    async () => [{ address: '100.90.12.34', family: 4 }, { address: 'fd7a:115c:a1e0::99', family: 6 }],
  );
  assert.deepEqual(tailscale, [{ address: '100.90.12.34', family: 4 }, { address: 'fd7a:115c:a1e0::99', family: 6 }]);

  await assert.rejects(
    () => resolveLocalCandidates('evil.example.com', AbortSignal.timeout(5_000), async () => [{ address: '93.184.216.34', family: 4 }]),
    /outside your local network or Tailscale tailnet/,
  );
  await assert.rejects(
    () => resolveLocalCandidates('rebind.example.com', AbortSignal.timeout(5_000), async () => [{ address: '100.90.12.34', family: 4 }, { address: '1.1.1.1', family: 4 }]),
    /outside your local network or Tailscale tailnet/,
  );
});

test('ThinkFilter strips split <think> blocks across chunk boundaries without damaging ordinary text', () => {
  const filter = new ThinkFilter();
  const pieces = ['<th', 'ink>internal ', 'reasoning</th', 'ink>\n\nHere is ', '1 < 2 and ', '<TH', 'INK>second thought</think> ', 'done.'];
  let out = '';
  for (const chunk of pieces) out += filter.push(chunk);
  out += filter.flush();
  assert.equal(out, 'Here is 1 < 2 and done.');

  const unclosed = new ThinkFilter();
  assert.equal(unclosed.push('Before <think>cut off mid thought') + unclosed.flush(), 'Before ');

  const leadingBlank = new ThinkFilter();
  assert.equal(leadingBlank.push('\n\n\nHere is the answer.') + leadingBlank.flush(), 'Here is the answer.');

  const allTools = [
    ...['library_research', 'items_list', 'item_read', 'today_read', 'edition', 'sources_list', 'sources_find', 'library_status', 'notes_list', 'notes_find', 'note_read', 'note_save', 'items_update', 'suggest_replies', 'ui_open_item', 'ui_show_items', 'ui_open_note', 'ui_open_view'],
    'podcast_queue', 'podcast_transcript', 'home_publish', 'automation_propose', 'x_words', 'library_backup',
  ].map(name => ({ name }));
  const general = selectLocalTools(allTools, 'Pull the best 5 technical articles from my library').map(t => t.name);
  assert.equal(general.includes('items_list'), true);
  assert.equal(general.includes('podcast_queue'), false);
  assert.equal(general.includes('home_publish'), false);
  assert.equal(general.includes('library_backup'), false);
  const podcastTurn = selectLocalTools(allTools, 'What did my podcasts say in the transcript?').map(t => t.name);
  assert.equal(podcastTurn.includes('podcast_transcript'), true);
  assert.equal(podcastTurn.includes('home_publish'), false);
  assert.ok(compactLocalSystem("You work only on the person's existing fn internet app. " + 'x'.repeat(5000)).length < 2500);
});

async function startMockOpenAiServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  return `http://127.0.0.1:${address.port}/v1`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

test('LocalModelRuntime streams Qwen-style responses, suppresses reasoning, executes gated tools, and aborts on foreign tools', async t => {
  const apiKey = 'sk-lm-synthetic-tailscale-key-12345';
  const receivedBodies = [];
  let mode = 'tool-loop';

  const baseUrl = await startMockOpenAiServer(t, async (req, res) => {
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unauthorized' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { id: 'text-embedding-nomic-embed-text-v1.5' },
          { id: 'qwen3.6-35b-a3b' },
          { id: 'mlx-community/gemma-4-26b-4bit' },
        ],
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const payload = JSON.parse(await readBody(req));
      receivedBodies.push(payload);
      if (mode === 'redirect') {
        res.writeHead(302, { Location: 'https://evil.example.com/steal' });
        res.end();
        return;
      }
      if (mode === 'context-overflow') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Prompt exceeds context length of 16384 tokens' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);

      if (mode === 'foreign-tool') {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_bad', function: { name: 'run_shell', arguments: '{"cmd":"id"}' } }] } }] });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (mode === 'bad-json-recovery') {
        const hasToolError = payload.messages.some(m => m.role === 'tool' && String(m.content).includes('Invalid JSON'));
        if (!hasToolError) {
          send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'items_list', arguments: '{not valid json' } }] } }] });
        } else {
          send({ choices: [{ delta: { content: 'Recovered cleanly.' } }] });
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const hasToolResult = payload.messages.some(m => m.role === 'tool');
      if (!hasToolResult) {
        send({ choices: [{ delta: { reasoning_content: 'First check the library.' } }] });
        send({ choices: [{ delta: { content: '<thi' } }] });
        send({ choices: [{ delta: { content: 'nk>planning tool call</think>' } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_abc', function: { name: 'items_list', arguments: '{"lim' } }] } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'it": 2}' } }] } }] });
      } else {
        send({ choices: [{ delta: { reasoning_content: 'Summarize what was returned.' } }] });
        send({ choices: [{ delta: { content: '<think>hidden</think>\nFound 2 items.' } }] });
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  let activeKey = apiKey;
  const runtime = new LocalModelRuntime({
    source: {
      config: () => ({ baseUrl, defaultModel: 'qwen3.6-35b-a3b' }),
      apiKey: () => ({ value: activeKey, configured: Boolean(activeKey), locked: false, unreadable: false }),
    },
  });

  const status = await runtime.status();
  assert.equal(status.ready, true);
  assert.equal(status.provider, '127.0.0.1');
  assert.equal(status.method, 'other');
  assert.equal(status.versionChecked, true);

  const models = await runtime.models();
  assert.deepEqual(models.map(m => ({ id: m.id, isDefault: m.isDefault })), [
    { id: 'qwen3.6-35b-a3b', isDefault: true },
    { id: 'mlx-community/gemma-4-26b-4bit', isDefault: false },
  ]);

  const called = [];
  const events = [];
  for await (const event of runtime.turn({
    system: 'System prompt.',
    prompt: 'What is in my library?',
    images: [{ contentType: 'image/png', data: 'iVBORw0KGgo=' }],
    model: 'qwen3.6-35b-a3b',
    tools: [{ name: 'items_list', description: 'List items', inputSchema: null, jsonSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { limit: { type: 'integer' } } }, confirm: 'none' }],
    callTool: async (name, args) => {
      called.push({ name, args });
      return { status: 'ok', data: { count: 2 } };
    },
  }, AbortSignal.timeout(10_000))) {
    events.push(event);
  }
  assert.deepEqual(called, [{ name: 'items_list', args: { limit: 2 } }]);
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'Found 2 items.');
  assert.equal(receivedBodies[0].tools[0].function.parameters.$schema, undefined, 'strips $schema for local server compatibility');
  assert.equal(receivedBodies[0].messages[1].content[1].image_url.url, 'data:image/png;base64,iVBORw0KGgo=');

  mode = 'foreign-tool';
  const foreignEvents = [];
  for await (const event of runtime.turn({
    system: 'System',
    prompt: 'Hello',
    model: 'qwen3.6-35b-a3b',
    tools: [{ name: 'items_list', description: 'List items', inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'none' }],
    callTool: async () => { throw new Error('must never be called for foreign tool'); },
  }, AbortSignal.timeout(10_000))) {
    foreignEvents.push(event);
  }
  assert.deepEqual(foreignEvents, [{ type: 'foreign_tool', name: 'run_shell' }]);

  mode = 'bad-json-recovery';
  const recoveryEvents = [];
  for await (const event of runtime.turn({
    system: 'System',
    prompt: 'Recover',
    model: 'qwen3.6-35b-a3b',
    tools: [{ name: 'items_list', description: 'List items', inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'none' }],
    callTool: async () => ({ status: 'ok' }),
  }, AbortSignal.timeout(10_000))) {
    recoveryEvents.push(event);
  }
  assert.equal(recoveryEvents.filter(e => e.type === 'text').map(e => e.text).join(''), 'Recovered cleanly.');

  mode = 'redirect';
  const redirectEvents = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Hi', model: 'qwen3.6-35b-a3b', tools: [], callTool: async () => ({}),
  }, AbortSignal.timeout(10_000))) {
    redirectEvents.push(event);
  }
  assert.equal(redirectEvents[0].type, 'failed');
  assert.match(redirectEvents[0].message, /redirect/i);

  mode = 'context-overflow';
  const overflowEvents = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Hi', model: 'qwen3.6-35b-a3b', tools: [], callTool: async () => ({}),
  }, AbortSignal.timeout(10_000))) {
    overflowEvents.push(event);
  }
  assert.equal(overflowEvents[0].type, 'failed');
  assert.match(overflowEvents[0].message, /context window/i);

  activeKey = 'wrong-key-99999';
  runtime.invalidate();
  const badKeyStatus = await runtime.status();
  assert.equal(badKeyStatus.ready, false);
  assert.match(badKeyStatus.problem, /refused the API key/i);
});

test('HTTP /api/v1/agent/local-model configures encrypted key, tests, runs chats and scheduled automations, and blocks paired devices', async t => {
  const apiKey = 'sk-lm-secret-value-never-exposed';
  const mockUrl = await startMockOpenAiServer(t, async (req, res) => {
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid key' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen3.6-35b-a3b' }, { id: 'mlx-community/gemma-4-26b' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: '<think>checking</think>Local model answered over Tailscale.' } }],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const service = makeService(t);
  const localRuntime = new LocalModelRuntime({
    source: {
      config: () => service.localModelSettings(),
      apiKey: () => service.localModelApiKeyStatus(),
    },
  });
  const agent = new Agent(service, { runtimes: [localRuntime] });
  const token = createAgentToken();
  const web = createWebServer(service, { agent: { service: agent, token } });
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => web.close(resolve)));
  const origin = `http://127.0.0.1:${web.address().port}`;
  const hostHeaders = { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', 'X-Fn-Internet-Agent': token };

  const initial = await (await fetch(`${origin}/api/v1/agent/local-model`, { headers: hostHeaders })).json();
  assert.equal(initial.configured, false);
  assert.equal(initial.apiKeyConfigured, false);

  const savedRes = await fetch(`${origin}/api/v1/agent/local-model`, {
    method: 'PUT',
    headers: hostHeaders,
    body: JSON.stringify({ baseUrl: mockUrl, defaultModel: 'qwen3.6-35b-a3b', apiKey }),
  });
  assert.equal(savedRes.status, 200);
  const savedText = await savedRes.text();
  assert.equal(savedText.includes(apiKey), false, 'API key must never appear in HTTP response');
  const saved = JSON.parse(savedText);
  assert.equal(saved.configured, true);
  assert.equal(saved.baseUrl, mockUrl);
  assert.equal(saved.defaultModel, 'qwen3.6-35b-a3b');
  assert.equal(saved.apiKeyConfigured, true);

  const testRes = await (await fetch(`${origin}/api/v1/agent/local-model/test`, {
    method: 'POST',
    headers: hostHeaders,
    body: JSON.stringify({}),
  })).json();
  assert.equal(testRes.ok, true);
  assert.deepEqual(testRes.models, ['qwen3.6-35b-a3b', 'mlx-community/gemma-4-26b']);

  const modelsRes = await (await fetch(`${origin}/api/v1/agent/models?runtime=local-model`, { headers: hostHeaders })).json();
  assert.equal(modelsRes.available, true);
  assert.deepEqual(modelsRes.items.map(item => item.id), ['qwen3.6-35b-a3b', 'mlx-community/gemma-4-26b']);

  // Paired remote device must be blocked from reading, changing, or testing local model settings.
  const pairing = await service.devices().startPairing({ name: 'Test iPhone', canApprove: true });
  const paired = await service.devices().pair({ code: pairing.code, name: 'Test iPhone' });
  const deviceHeaders = { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', 'X-Fn-Internet-Agent': paired.token };
  for (const [method, path, body] of [
    ['GET', '/api/v1/agent/local-model', undefined],
    ['PUT', '/api/v1/agent/local-model', JSON.stringify({ baseUrl: 'http://127.0.0.1:9999/v1' })],
    ['POST', '/api/v1/agent/local-model/test', JSON.stringify({})],
  ]) {
    const refused = await fetch(`${origin}${path}`, { method, headers: deviceHeaders, ...(body ? { body } : {}) });
    assert.equal(refused.status, 403, `${method} ${path} must refuse paired devices`);
    const err = await refused.json();
    assert.equal(err.code, 'this_computer_only');
  }

  // Ask a real question using the slash-containing model ID and verify scheduled automation also runs cleanly.
  const askRes = await fetch(`${origin}/api/v1/agent/messages`, {
    method: 'POST',
    headers: hostHeaders,
    body: JSON.stringify({ question: 'Summarize my library', runtime: 'local-model', model: 'mlx-community/gemma-4-26b' }),
  });
  assert.equal(askRes.status, 200);
  const sseText = await askRes.text();
  assert.match(sseText, /Local model answered over Tailscale\./);

  const automation = agent.createAutomation({
    name: 'Local daily digest',
    instruction: 'Summarize what is new.',
    hours: [7],
    days: [1],
    runtime: 'local-model',
    model: 'qwen3.6-35b-a3b',
    target: 'chat',
  });
  const started = await agent.startAutomation(automation.id, AbortSignal.timeout(10_000), { scheduled: true });
  await started.finished;
  const runChat = agent.readChat(started.chatId);
  assert.match(runChat.messages.items.at(-1).text, /Local model answered over Tailscale\./);

  // Disconnect clears both URL and encrypted key.
  const cleared = await (await fetch(`${origin}/api/v1/agent/local-model`, {
    method: 'PUT',
    headers: hostHeaders,
    body: JSON.stringify({ baseUrl: null, defaultModel: null, apiKey: null }),
  })).json();
  assert.equal(cleared.configured, false);
  assert.equal(cleared.apiKeyConfigured, false);
  assert.equal(service.localModelApiKeyStatus().configured, false);
});
