import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Agent, createAgentToken } from '../dist/core/agent.js';
import {
  compactLocalSystem,
  compactSchemaNode,
  isLocalOrPrivateIp,
  LocalModelConfigError,
  LocalModelRuntime,
  parseLocalModelUrl,
  parseModelList,
  resolveEffectiveModel,
  resolveLocalCandidates,
  selectLocalTools,
  ThinkFilter,
} from '../dist/core/agent-local.js';
import { AgentToolGate } from '../dist/core/tools.js';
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

test('isLocalOrPrivateIp, parseLocalModelUrl, and resolveLocalCandidates enforce private networks, metadata blocks, and HTTPS outside loopback', async () => {
  for (const ip of ['127.0.0.1', '::1', '10.0.0.5', '172.16.4.2', '192.168.1.50', '100.64.0.1', '100.115.92.10', 'fd7a:115c:a1e0::1']) {
    assert.equal(isLocalOrPrivateIp(ip), true, `expected ${ip} to be allowed`);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '169.254.169.254', '100.100.100.200', 'fd00:ec2::254', 'fe80::1', '0.0.0.0', '224.0.0.1']) {
    assert.equal(isLocalOrPrivateIp(ip), false, `expected ${ip} to be blocked`);
  }

  assert.equal(parseLocalModelUrl('https://chriss-macbook-pro.tail98c6a0.ts.net/v1').href, 'https://chriss-macbook-pro.tail98c6a0.ts.net/v1');
  assert.equal(parseLocalModelUrl('https://100.80.1.2:11434/').href, 'https://100.80.1.2:11434/v1');
  assert.equal(parseLocalModelUrl('http://127.0.0.1:1234').href, 'http://127.0.0.1:1234/v1');
  assert.equal(parseLocalModelUrl('http://localhost:11434/v1').href, 'http://localhost:11434/v1');
  assert.equal(parseLocalModelUrl('http://[::1]:1234/').href, 'http://[::1]:1234/v1');
  assert.equal(parseLocalModelUrl('http://127.0.0.1:1234/v1/chat/completions').href, 'http://127.0.0.1:1234/v1');
  assert.equal(parseLocalModelUrl('http://127.0.0.1:1234/v1/models/').href, 'http://127.0.0.1:1234/v1');

  for (const bad of [
    '',
    'ftp://127.0.0.1:1234/v1',
    'http://user:pass@127.0.0.1:1234/v1',
    'http://127.0.0.1:1234/v1?foo=bar',
    'http://127.0.0.1:1234/v1#frag',
    'https://8.8.8.8/v1',
    'http://169.254.169.254/latest/meta-data',
    'https://100.100.100.200/v1',
    'https://[fd00:ec2::254]/v1',
    // Non-loopback plain HTTP must be rejected to protect tokens and private library text in transit.
    'http://100.80.1.2:11434/v1',
    'http://192.168.1.50:1234/v1',
    'http://my-mac.tail98c6a0.ts.net/v1',
  ]) {
    assert.throws(() => parseLocalModelUrl(bad), LocalModelConfigError, `expected ${bad} to throw LocalModelConfigError`);
  }

  const tailscale = await resolveLocalCandidates(
    'chriss-macbook-pro.tail98c6a0.ts.net',
    AbortSignal.timeout(5_000),
    async () => [{ address: '100.90.12.34', family: 4 }, { address: 'fd7a:115c:a1e0::99', family: 6 }],
    'https:',
  );
  assert.deepEqual(tailscale, [{ address: '100.90.12.34', family: 4 }, { address: 'fd7a:115c:a1e0::99', family: 6 }]);

  // Plain HTTP resolving to a non-loopback private address must also be rejected at DNS resolution time.
  await assert.rejects(
    () => resolveLocalCandidates('localhost', AbortSignal.timeout(5_000), async () => [{ address: '192.168.1.50', family: 4 }], 'http:'),
    /only resolve to loopback/i,
  );

  await assert.rejects(
    () => resolveLocalCandidates('evil.example.com', AbortSignal.timeout(5_000), async () => [{ address: '93.184.216.34', family: 4 }], 'https:'),
    /outside your local network or Tailscale tailnet/,
  );
  await assert.rejects(
    () => resolveLocalCandidates('rebind.example.com', AbortSignal.timeout(5_000), async () => [{ address: '100.90.12.34', family: 4 }, { address: '1.1.1.1', family: 4 }], 'https:'),
    /outside your local network or Tailscale tailnet/,
  );
  await assert.rejects(
    () => resolveLocalCandidates('meta.internal', AbortSignal.timeout(5_000), async () => [{ address: '100.100.100.200', family: 4 }], 'https:'),
    /outside your local network or Tailscale tailnet/,
  );
});

test('ThinkFilter strips leading and prefilled thinking while preserving literal <think> tags in visible prose', () => {
  const filter = new ThinkFilter();
  const pieces = ['<th', 'ink>internal ', 'reasoning</th', 'ink>\n\nHere is ', '1 < 2 and ', 'done.'];
  let out = '';
  for (const chunk of pieces) out += filter.push(chunk);
  out += filter.flush();
  assert.equal(out, 'Here is 1 < 2 and done.');

  // Once visible prose starts, literal <think> mentions inside the answer must not be swallowed.
  const literal = new ThinkFilter();
  const literalOut = literal.push('<think>plan</think>\nIn HTML, the <think> tag is literal prose here.') + literal.flush();
  assert.equal(literalOut, 'In HTML, the <think> tag is literal prose here.');

  // Prefilled thinking template (opening <think> emitted by server template, only closing </think> in delta).
  const prefilled = new ThinkFilter({ expectPrefilledThink: true });
  const prefilledOut = prefilled.push('Let me think step by step...') + prefilled.push('</th') + prefilled.push('ink>\n\nThe answer is 42.') + prefilled.flush();
  assert.equal(prefilledOut, 'The answer is 42.');

  // If the server already emitted separate reasoning_content, plain prose without </think> is not held back.
  const separate = new ThinkFilter({ expectPrefilledThink: true });
  separate.noteSeparateReasoning();
  assert.equal(separate.push('Direct visible reply.') + separate.flush(), 'Direct visible reply.');

  const unclosed = new ThinkFilter();
  assert.equal(unclosed.push('<think>cut off mid thought') + unclosed.flush(), '');

  const leadingBlank = new ThinkFilter();
  assert.equal(leadingBlank.push('\n\n\nHere is the answer.') + leadingBlank.flush(), 'Here is the answer.');
});

test('selectLocalTools, compactLocalSystem, compactSchemaNode, and model list hygiene match real gate contracts', t => {
  const service = makeService(t);
  const gate = new AgentToolGate(service);
  // Ensure the example in LOCAL_SYSTEM_BASE (items_list with connectorId: "rss" and limit: 20) passes real schema validation.
  const decision = gate.decide('items_list', { connectorId: 'rss', limit: 20 });
  assert.equal(decision.action, 'run');

  // compactSchemaNode preserves additionalProperties: false while stripping $schema.
  const compacted = compactSchemaNode({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: false,
    properties: {
      limit: { type: 'integer', description: 'A very long description '.repeat(10) },
    },
  });
  assert.equal(compacted.$schema, undefined);
  assert.equal(compacted.additionalProperties, false);
  assert.ok(compacted.properties.limit.description.length <= 97);

  const allTools = [
    ...['library_research', 'items_list', 'item_read', 'today_read', 'edition', 'sources_list', 'sources_find', 'library_status', 'notes_list', 'notes_find', 'note_read', 'note_save', 'items_update', 'suggest_replies', 'ui_open_item', 'ui_show_items', 'ui_open_note', 'ui_open_view'],
    'podcast_queue', 'podcast_transcript', 'podcast_subscribe', 'home_publish', 'home_shapes',
    'automation_propose', 'x_words', 'people_set', 'today_rebuild', 'items_mark_read',
    'schedule_read', 'schedule_set', 'library_backup', 'web_search',
  ].map(name => ({ name }));

  const general = selectLocalTools(allTools, { scopeKind: null, userText: 'Pull the best 5 technical articles from my library' }).map(tool => tool.name);
  assert.equal(general.includes('items_list'), true);
  assert.equal(general.includes('podcast_queue'), false);
  assert.equal(general.includes('home_publish'), false);
  assert.equal(general.includes('library_backup'), false);

  // Domain coverage for structured hints and common user phrasings.
  assert.equal(selectLocalTools(allTools, { scopeKind: null, userText: 'Rebuild Today' }).some(tool => tool.name === 'today_rebuild'), true);
  assert.equal(selectLocalTools(allTools, { scopeKind: null, userText: 'What is my schedule?' }).some(tool => tool.name === 'schedule_read'), true);
  assert.equal(selectLocalTools(allTools, { scopeKind: null, userText: 'Every Monday at 7, prepare a summary' }).some(tool => tool.name === 'automation_propose'), true);
  assert.equal(selectLocalTools(allTools, { scopeKind: null, userText: 'Restyle my broadsheet' }).some(tool => tool.name === 'home_publish'), true);
  assert.equal(selectLocalTools(allTools, { scopeKind: null, userText: 'Make @jane a favorite' }).some(tool => tool.name === 'people_set'), true);
  assert.equal(selectLocalTools(allTools, { scopeKind: null, userText: 'Mark everything in Tech as read' }).some(tool => tool.name === 'items_mark_read'), true);
  assert.equal(selectLocalTools(allTools, { scopeKind: null, userText: 'Subscribe to This American Life' }).some(tool => tool.name === 'podcast_subscribe'), true);
  assert.equal(selectLocalTools(allTools, { scopeKind: 'item', itemConnectorId: 'podcast', userText: 'Summarize this' }).some(tool => tool.name === 'podcast_transcript'), true);

  const compact = compactLocalSystem("You work only on the person's existing fn internet app. " + 'x'.repeat(5000), ['items_list', 'home_publish']);
  assert.ok(compact.length < 3000);
  assert.match(compact, /HOME:/);
  assert.match(compact, /limit: 20/);

  // Model list scrubbing: strips reflected secrets and rejects embedding-only servers.
  const secret = 'sk-super-secret-bearer-token-9999';
  const scrubbed = parseModelList({
    data: [
      { id: secret },
      { id: `prefix-${secret}` },
      { id: 'text-embedding-nomic-embed-text-v1.5' },
      { id: 'mlx-community/qwen3.6-35b-a3b@4bit' },
    ],
  }, secret);
  assert.deepEqual(scrubbed, { models: ['mlx-community/qwen3.6-35b-a3b@4bit'], embeddingOnly: false });

  const embedOnly = parseModelList({ data: [{ id: 'text-embedding-3-small' }, { id: 'nomic-embed-text' }] });
  assert.deepEqual(embedOnly, { models: [], embeddingOnly: true });

  // resolveEffectiveModel aligns models() and turn() when configured defaultModel is stale.
  assert.equal(resolveEffectiveModel('old-unloaded-model', ['qwen3.6-35b-a3b', 'gemma-4-26b']), 'qwen3.6-35b-a3b');
  assert.equal(resolveEffectiveModel('gemma-4-26b', ['qwen3.6-35b-a3b', 'gemma-4-26b']), 'gemma-4-26b');
  assert.equal(resolveEffectiveModel(null, ['qwen3.6-35b-a3b']), 'qwen3.6-35b-a3b');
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

test('LocalModelRuntime handles split UTF-8, multiline SSE, strict error/truncation semantics, tool batching, and foreign-tool safety', async t => {
  const apiKey = 'sk-lm-synthetic-tailscale-key-12345';
  const receivedBodies = [];
  let mode = 'tool-loop';
  let modelsList = [
    { id: 'text-embedding-nomic-embed-text-v1.5' },
    { id: 'qwen3.6-35b-a3b' },
    { id: 'mlx-community/gemma-4-26b@4bit' },
  ];

  const baseUrl = await startMockOpenAiServer(t, async (req, res) => {
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unauthorized' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: modelsList }));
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
      if (mode === 'http200-json-error') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Backend OOM during decode' } }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);

      if (mode === 'split-utf8-and-multiline-sse') {
        const line = Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Café 🚀' }, finish_reason: null }] })}\n\n`, 'utf8');
        // Split directly inside the multi-byte UTF-8 sequence for 'é' and '🚀'.
        const ePos = line.indexOf(0xc3);
        res.write(line.subarray(0, ePos + 1));
        res.write(line.subarray(ePos + 1));
        // Multiline SSE data event.
        res.write('data: {"choices":[{"delta":{"content":" ok"},\n');
        res.write('data: "finish_reason":"stop"}]}\n\n');
        res.write('data: [DONE]\n\n');
        // Trailing malformed chunk after [DONE] must be ignored.
        res.write('data: {broken trailing data\n\n');
        res.end();
        return;
      }

      if (mode === 'truncated-length') {
        send({ choices: [{ delta: { content: 'Partial answer', tool_calls: [{ index: 0, id: 'call_trunc', function: { name: 'items_list', arguments: '{"limit":2}' } }] }, finish_reason: 'length' }] });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (mode === 'sse-error') {
        res.write('event: error\ndata: {"error":{"message":"Model unloaded mid-stream"}}\n\n');
        res.end();
        return;
      }

      if (mode === 'malformed-sse') {
        res.write('data: {not valid json\n\n');
        res.end();
        return;
      }

      if (mode === 'premature-eof') {
        send({ choices: [{ delta: { content: 'Cut off halfway' }, finish_reason: null }] });
        res.end();
        return;
      }

      if (mode === 'empty-stream') {
        send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (mode === 'mixed-foreign-batch') {
        // First tool is allowed, second is foreign — first tool MUST NOT run!
        send({
          choices: [{
            delta: {
              tool_calls: [
                { index: 0, id: 'call_ok', function: { name: 'items_list', arguments: '{"limit":1}' } },
                { index: 1, id: 'call_bad', function: { name: 'run_shell', arguments: '{"cmd":"id"}' } },
              ],
            },
            finish_reason: 'tool_calls',
          }],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (mode === 'parallel-same-index-and-object-args') {
        const hasToolResult = payload.messages.some(m => m.role === 'tool');
        if (!hasToolResult) {
          // Two distinct tool calls reusing index 0, plus object-valued arguments.
          send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'items_list', arguments: { limit: 1 } } }] } }] });
          send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_b', function: { name: 'items_list', arguments: '{"limit":2}' } }] }, finish_reason: 'tool_calls' }] });
        } else {
          send({ choices: [{ delta: { content: 'Both calls ran.' }, finish_reason: 'stop' }] });
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (mode === 'non-object-args-recovery') {
        const hasToolError = payload.messages.some(m => m.role === 'tool' && String(m.content).includes('JSON object'));
        if (!hasToolError) {
          send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_str', function: { name: 'items_list', arguments: '"not-an-object"' } }] }, finish_reason: 'tool_calls' }] });
        } else {
          send({ choices: [{ delta: { content: 'Recovered from non-object args.' }, finish_reason: 'stop' }] });
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (mode === 'trimmed-but-approved-tool') {
        // Calls a tool that was in input.tools (approved) even though selectLocalTools trimmed it out.
        const hasToolResult = payload.messages.some(m => m.role === 'tool');
        if (!hasToolResult) {
          send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_t', function: { name: 'podcast_queue', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
        } else {
          send({ choices: [{ delta: { content: 'Approved trimmed tool succeeded.' }, finish_reason: 'stop' }] });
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
        send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'it": 2}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { reasoning_content: 'Summarize what was returned.' } }] });
        send({ choices: [{ delta: { content: '<think>hidden</think>\nFound 2 items.' }, finish_reason: 'stop' }] });
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  let activeKey = apiKey;
  let generation = 1;
  let endpointId = 'ep-1';
  const runtime = new LocalModelRuntime({
    source: {
      config: () => ({ baseUrl, defaultModel: 'qwen3.6-35b-a3b', endpointId, generation }),
      apiKey: () => ({ value: activeKey, configured: Boolean(activeKey), locked: false, unreadable: false }),
      generation: () => generation,
    },
  });

  const status = await runtime.status();
  assert.equal(status.ready, true);
  assert.equal(status.provider, '127.0.0.1');
  assert.equal(status.method, 'other');
  assert.equal(status.plan, 'self-hosted');
  assert.equal(status.versionChecked, true);

  const models = await runtime.models();
  assert.deepEqual(models.map(m => ({ id: m.id, isDefault: m.isDefault })), [
    { id: 'qwen3.6-35b-a3b', isDefault: true },
    { id: 'mlx-community/gemma-4-26b@4bit', isDefault: false },
  ]);

  const itemTool = {
    name: 'items_list',
    description: 'List items',
    inputSchema: null,
    jsonSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', additionalProperties: false, properties: { limit: { type: 'integer' } } },
    confirm: 'none',
  };

  // Standard tool loop + image attachment + $schema stripping + additionalProperties preservation.
  const called = [];
  const events = [];
  for await (const event of runtime.turn({
    system: 'System prompt.',
    prompt: 'What is in my library?',
    images: [{ contentType: 'image/png', data: 'iVBORw0KGgo=' }],
    model: 'qwen3.6-35b-a3b',
    tools: [itemTool],
    callTool: async (name, args) => {
      called.push({ name, args });
      return { status: 'ok', data: { count: 2 } };
    },
  }, AbortSignal.timeout(10_000))) {
    events.push(event);
  }
  assert.deepEqual(called, [{ name: 'items_list', args: { limit: 2 } }]);
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'Found 2 items.');
  assert.equal(receivedBodies[0].tools[0].function.parameters.$schema, undefined);
  assert.equal(receivedBodies[0].tools[0].function.parameters.additionalProperties, false);
  assert.equal(receivedBodies[0].messages[1].content[1].image_url.url, 'data:image/png;base64,iVBORw0KGgo=');

  // Split UTF-8 + multiline SSE + trailing data after [DONE].
  mode = 'split-utf8-and-multiline-sse';
  const utf8Events = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Hello', model: 'qwen3.6-35b-a3b', tools: [], callTool: async () => ({}),
  }, AbortSignal.timeout(10_000))) {
    utf8Events.push(event);
  }
  assert.equal(utf8Events.some(e => e.type === 'failed'), false);
  assert.equal(utf8Events.filter(e => e.type === 'text').map(e => e.text).join(''), 'Café 🚀 ok');

  // Truncated finish_reason: "length" fails AND does not execute the partial tool call.
  mode = 'truncated-length';
  let truncatedToolRan = false;
  const truncEvents = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Hi', model: 'qwen3.6-35b-a3b', tools: [itemTool],
    callTool: async () => { truncatedToolRan = true; return { status: 'ok' }; },
  }, AbortSignal.timeout(10_000))) {
    truncEvents.push(event);
  }
  assert.equal(truncatedToolRan, false);
  assert.equal(truncEvents.at(-1).type, 'failed');
  assert.match(truncEvents.at(-1).message, /output or context limit/i);

  // Strict failure modes: HTTP 200 error, SSE error, malformed SSE, premature EOF, empty stream.
  for (const [badMode, expectedPattern] of [
    ['http200-json-error', /reported an error/i],
    ['sse-error', /reported a stream error/i],
    ['malformed-sse', /unexpected|malformed/i],
    ['premature-eof', /ended|before finishing/i],
    ['empty-stream', /empty|no response/i],
    ['redirect', /redirect/i],
    ['context-overflow', /context window/i],
  ]) {
    mode = badMode;
    const out = [];
    for await (const event of runtime.turn({
      system: 'System', prompt: 'Hi', model: 'qwen3.6-35b-a3b', tools: [], callTool: async () => ({}),
    }, AbortSignal.timeout(10_000))) {
      out.push(event);
    }
    assert.equal(out.at(-1)?.type, 'failed', `expected ${badMode} to fail`);
    assert.match(out.at(-1).message, expectedPattern, `unexpected message for ${badMode}`);
  }

  // Whole-batch foreign tool validation: first valid tool MUST NOT execute if second tool is foreign.
  mode = 'mixed-foreign-batch';
  let validToolRanBeforeForeign = false;
  const foreignEvents = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Hello', model: 'qwen3.6-35b-a3b', tools: [itemTool],
    callTool: async () => { validToolRanBeforeForeign = true; return { status: 'ok' }; },
  }, AbortSignal.timeout(10_000))) {
    foreignEvents.push(event);
  }
  assert.equal(validToolRanBeforeForeign, false);
  assert.deepEqual(foreignEvents, [{ type: 'foreign_tool', name: 'run_shell' }]);

  // Parallel calls reusing index 0 + object-valued arguments.
  mode = 'parallel-same-index-and-object-args';
  const parallelCalls = [];
  const parallelEvents = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Parallel', model: 'qwen3.6-35b-a3b', tools: [itemTool],
    callTool: async (name, args) => { parallelCalls.push({ name, args }); return { status: 'ok' }; },
  }, AbortSignal.timeout(10_000))) {
    parallelEvents.push(event);
  }
  assert.deepEqual(parallelCalls, [{ name: 'items_list', args: { limit: 1 } }, { name: 'items_list', args: { limit: 2 } }]);
  assert.equal(parallelEvents.filter(e => e.type === 'text').map(e => e.text).join(''), 'Both calls ran.');

  // Non-object JSON arguments do not execute the tool with {}.
  mode = 'non-object-args-recovery';
  let badArgToolRan = false;
  const recoveryEvents = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Recover', model: 'qwen3.6-35b-a3b', tools: [itemTool],
    callTool: async () => { badArgToolRan = true; return { status: 'ok' }; },
  }, AbortSignal.timeout(10_000))) {
    recoveryEvents.push(event);
  }
  assert.equal(badArgToolRan, false);
  assert.equal(recoveryEvents.filter(e => e.type === 'text').map(e => e.text).join(''), 'Recovered from non-object args.');

  // Approved tool in input.tools that was trimmed by selectLocalTools still runs cleanly without false foreign_tool.
  mode = 'trimmed-but-approved-tool';
  const trimmedCalls = [];
  const trimmedEvents = [];
  for await (const event of runtime.turn({
    system: 'System',
    prompt: 'General news question',
    localHint: { scopeKind: null, userText: 'General news question' },
    model: 'qwen3.6-35b-a3b',
    tools: [itemTool, { name: 'podcast_queue', description: 'Queue', inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'none' }],
    callTool: async (name, args) => { trimmedCalls.push({ name, args }); return { status: 'ok' }; },
  }, AbortSignal.timeout(10_000))) {
    trimmedEvents.push(event);
  }
  assert.deepEqual(trimmedCalls, [{ name: 'podcast_queue', args: {} }]);
  assert.equal(trimmedEvents.filter(e => e.type === 'text').map(e => e.text).join(''), 'Approved trimmed tool succeeded.');

  // Mid-turn config change (generation bump during tool execution) stops before the next model request.
  mode = 'tool-loop';
  const midTurnEvents = [];
  for await (const event of runtime.turn({
    system: 'System', prompt: 'Check library', model: 'qwen3.6-35b-a3b', tools: [itemTool],
    callTool: async () => {
      generation += 1;
      endpointId = 'ep-2';
      return { status: 'ok' };
    },
  }, AbortSignal.timeout(10_000))) {
    midTurnEvents.push(event);
  }
  assert.equal(midTurnEvents.at(-1)?.type, 'failed');
  assert.match(midTurnEvents.at(-1).message, /changed while answering/i);

  // Embedding-only server reports not ready.
  modelsList = [{ id: 'text-embedding-nomic-embed-text-v1.5' }];
  runtime.invalidate();
  const embedStatus = await runtime.status();
  assert.equal(embedStatus.ready, false);
  assert.match(embedStatus.problem, /only embedding models/i);

  // Bad API key reports refused.
  modelsList = [{ id: 'qwen3.6-35b-a3b' }];
  activeKey = 'wrong-key-99999';
  runtime.invalidate();
  const badKeyStatus = await runtime.status();
  assert.equal(badKeyStatus.ready, false);
  assert.match(badKeyStatus.problem, /refused the API key/i);
});

test('HTTP /api/v1/agent/local-model enforces 400 validation, cross-endpoint key isolation, chat/automation isolation, and paired-device blocks', async t => {
  const apiKeyA = 'sk-lm-server-a-secret-key-12345';
  const apiKeyB = 'sk-lm-server-b-secret-key-67890';
  const serverBSeenKeys = [];

  const mockUrlA = await startMockOpenAiServer(t, async (req, res) => {
    if (req.headers.authorization !== `Bearer ${apiKeyA}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid key A' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen3.6-35b-a3b' }, { id: 'mlx-community/gemma-4-26b@4bit' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: '<think>checking</think>Answered by server A.' } }],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const mockUrlB = await startMockOpenAiServer(t, async (req, res) => {
    if (req.headers.authorization) serverBSeenKeys.push(req.headers.authorization);
    if (req.headers.authorization !== `Bearer ${apiKeyB}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid key B' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gemma-4-26b' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: 'Answered by server B.' } }],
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
      generation: () => service.localModelGeneration(),
    },
  });
  const agent = new Agent(service, { runtimes: [localRuntime] });
  const token = createAgentToken();
  const web = createWebServer(service, { agent: { service: agent, token } });
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => web.close(resolve)));
  const origin = `http://127.0.0.1:${web.address().port}`;
  const hostHeaders = { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', 'X-Fn-Internet-Agent': token };

  // Invalid inputs must return HTTP 400 with stable field, never HTTP 500.
  for (const [body, expectedField] of [
    [{ baseUrl: 'https://8.8.8.8/v1' }, 'baseUrl'],
    [{ baseUrl: 'http://100.80.1.2:11434/v1' }, 'baseUrl'],
    [{ baseUrl: mockUrlA, defaultModel: '../bad' }, 'defaultModel'],
    [{ baseUrl: mockUrlA, apiKey: 'short' }, 'apiKey'],
    [{ baseUrl: null, apiKey: apiKeyA }, 'baseUrl'],
  ]) {
    const res = await fetch(`${origin}/api/v1/agent/local-model`, {
      method: 'PUT',
      headers: hostHeaders,
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 400, JSON.stringify(body));
    const err = await res.json();
    assert.equal(err.code, 'invalid_request');
    assert.equal(err.field, expectedField);
  }

  // Save Server A with key A.
  const savedRes = await fetch(`${origin}/api/v1/agent/local-model`, {
    method: 'PUT',
    headers: hostHeaders,
    body: JSON.stringify({ baseUrl: mockUrlA, defaultModel: 'qwen3.6-35b-a3b', apiKey: apiKeyA }),
  });
  assert.equal(savedRes.status, 200);
  const savedText = await savedRes.text();
  assert.equal(savedText.includes(apiKeyA), false, 'API key must never appear in HTTP response');
  const saved = JSON.parse(savedText);
  assert.equal(saved.configured, true);
  assert.equal(saved.baseUrl, mockUrlA);
  assert.equal(saved.defaultModel, 'qwen3.6-35b-a3b');
  assert.equal(saved.apiKeyConfigured, true);

  // Changing URL without providing a new key or clearing the old key is refused (400 field: 'apiKey'), keeping Server A intact.
  const crossReuse = await fetch(`${origin}/api/v1/agent/local-model`, {
    method: 'PUT',
    headers: hostHeaders,
    body: JSON.stringify({ baseUrl: mockUrlB }),
  });
  assert.equal(crossReuse.status, 400);
  assert.equal((await crossReuse.json()).field, 'apiKey');
  assert.equal(service.localModelSettings().baseUrl, mockUrlA);

  // Changing URL with an invalid replacement key is refused atomically without changing URL or leaking key A to Server B.
  const badReplace = await fetch(`${origin}/api/v1/agent/local-model`, {
    method: 'PUT',
    headers: hostHeaders,
    body: JSON.stringify({ baseUrl: mockUrlB, apiKey: 'too-sh' }),
  });
  assert.equal(badReplace.status, 400);
  assert.equal((await badReplace.json()).field, 'apiKey');
  assert.equal(service.localModelSettings().baseUrl, mockUrlA);
  assert.deepEqual(serverBSeenKeys, []);

  // Test connection and models discovery on Server A.
  const testRes = await (await fetch(`${origin}/api/v1/agent/local-model/test`, {
    method: 'POST',
    headers: hostHeaders,
    body: JSON.stringify({}),
  })).json();
  assert.equal(testRes.ok, true);
  assert.deepEqual(testRes.models, ['qwen3.6-35b-a3b', 'mlx-community/gemma-4-26b@4bit']);

  const modelsRes = await (await fetch(`${origin}/api/v1/agent/models?runtime=local-model`, { headers: hostHeaders })).json();
  assert.equal(modelsRes.available, true);
  assert.deepEqual(modelsRes.items.map(item => item.id), ['qwen3.6-35b-a3b', 'mlx-community/gemma-4-26b@4bit']);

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

  // Ask a question on Server A using a slash + @ model ID, and create an automation on Server A.
  const askRes = await fetch(`${origin}/api/v1/agent/messages`, {
    method: 'POST',
    headers: hostHeaders,
    body: JSON.stringify({ question: 'Summarize my library', runtime: 'local-model', model: 'mlx-community/gemma-4-26b@4bit' }),
  });
  assert.equal(askRes.status, 200);
  const sseLines = (await askRes.text()).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const startedLine = sseLines.find(line => line.type === 'started');
  assert.ok(startedLine?.chatId);
  assert.equal(sseLines.filter(line => line.type === 'text').map(line => line.text).join(''), 'Answered by server A.');

  const automation = agent.createAutomation({
    name: 'Local daily digest',
    instruction: 'Summarize what is new.',
    hours: [7],
    days: [1],
    runtime: 'local-model',
    model: 'mlx-community/gemma-4-26b@4bit',
    target: 'chat',
  });
  const started = await agent.startAutomation(automation.id, AbortSignal.timeout(10_000), { scheduled: true });
  await started.finished;
  const runChat = agent.readChat(started.chatId);
  assert.match(runChat.messages.items.at(-1).text, /Answered by server A\./);

  // Switch cleanly to Server B with key B.
  const switched = await fetch(`${origin}/api/v1/agent/local-model`, {
    method: 'PUT',
    headers: hostHeaders,
    body: JSON.stringify({ baseUrl: mockUrlB, defaultModel: 'gemma-4-26b', apiKey: apiKeyB }),
  });
  assert.equal(switched.status, 200);
  assert.equal(serverBSeenKeys.includes(`Bearer ${apiKeyA}`), false, 'Server B must never receive Server A key');

  // Continuing Server A's chat on Server B must be refused (409 conflict).
  const crossChat = await fetch(`${origin}/api/v1/agent/chats/${startedLine.chatId}/messages`, {
    method: 'POST',
    headers: hostHeaders,
    body: JSON.stringify({ question: 'Continue on the new server' }),
  });
  assert.equal(crossChat.status, 409);
  assert.equal((await crossChat.json()).code, 'conflict');

  // Running Server A's automation on Server B must be refused until reviewed/saved.
  await assert.rejects(
    () => agent.startAutomation(automation.id, AbortSignal.timeout(10_000), { scheduled: true }),
    err => err.status === 409 && err.code === 'conflict',
  );
  // After explicit review/save on Server B, the automation runs cleanly on Server B.
  agent.updateAutomation(automation.id, { model: 'gemma-4-26b' });
  const startedB = await agent.startAutomation(automation.id, AbortSignal.timeout(10_000), { scheduled: true });
  await startedB.finished;
  assert.match(agent.readChat(startedB.chatId).messages.items.at(-1).text, /Answered by server B\./);

  // Disconnecting with baseUrl: null (even without apiKey: null) always removes the saved key.
  const cleared = await (await fetch(`${origin}/api/v1/agent/local-model`, {
    method: 'PUT',
    headers: hostHeaders,
    body: JSON.stringify({ baseUrl: null }),
  })).json();
  assert.equal(cleared.configured, false);
  assert.equal(cleared.apiKeyConfigured, false);
  assert.equal(service.localModelApiKeyStatus().configured, false);
});

test('compactLocalSystem, selectLocalTools, and specializeLocalTool adapt web search to configured providers', async () => {
  const { compactLocalSystem, selectLocalTools, specializeLocalTool } = await import('../dist/core/agent-local.js');
  const fakeTools = Array.from({ length: 25 }, (_, i) => ({
    name: i === 0 ? 'library_research' : i === 1 ? 'web_search' : i === 2 ? 'firecrawl_read' : `tool_${i}`,
  }));
  const longSystem = `You work only on the person's existing fn internet app. ${'x'.repeat(4000)}`;

  // With Brave configured (and not Firecrawl): web_search stays, firecrawl_read is dropped, schema strips `native`.
  const braveHint = {
    scopeKind: 'item',
    section: null,
    itemConnectorId: 'rss',
    userText: 'Do a search for more articles about this',
    configuredSearchProviders: ['brave'],
    defaultSearchProvider: 'brave',
  };
  const selectedWithBrave = selectLocalTools(fakeTools, braveHint);
  assert.ok(selectedWithBrave.some(tool => tool.name === 'web_search'));
  assert.equal(selectedWithBrave.some(tool => tool.name === 'firecrawl_read'), false);
  const promptWithBrave = compactLocalSystem(longSystem, selectedWithBrave.map(tool => tool.name), braveHint);
  assert.match(promptWithBrave, /WEB SEARCH: Local models have no built-in web search/);
  assert.match(promptWithBrave, /brave \(Brave\)/);
  assert.match(promptWithBrave, /Default search provider: brave/);
  assert.doesNotMatch(promptWithBrave, /Connections -> Providers/);

  const specialized = specializeLocalTool({
    name: 'web_search',
    description: 'Leave out provider to search with your own built-in web search...',
    jsonSchema: { type: 'object', properties: { provider: { type: 'string', enum: ['native', 'brave'] }, query: { type: 'string' } } },
  }, braveHint);
  assert.doesNotMatch(specialized.function.description, /native|built-in/i);
  assert.deepEqual(specialized.function.parameters.required, ['provider', 'query']);
  assert.deepEqual(specialized.function.parameters.properties.provider.enum, ['brave']);

  // With zero search keys saved: web_search and firecrawl_read are dropped, and system still points to Settings -> API Providers.
  const noKeyHint = {
    scopeKind: 'item',
    section: null,
    itemConnectorId: 'rss',
    userText: 'Do a search for more articles about this',
    configuredSearchProviders: [],
    defaultSearchProvider: null,
  };
  const selectedNoKeys = selectLocalTools(fakeTools, noKeyHint);
  assert.equal(selectedNoKeys.some(tool => tool.name === 'web_search'), false);
  assert.equal(selectedNoKeys.some(tool => tool.name === 'firecrawl_read'), false);
  const promptNoKeys = compactLocalSystem(longSystem, selectedNoKeys.map(tool => tool.name), noKeyHint);
  assert.match(promptNoKeys, /Settings -> API Providers/);

  const promptWithoutSearch = compactLocalSystem(longSystem, ['library_research']);
  assert.doesNotMatch(promptWithoutSearch, /WEB SEARCH:/);
});

test('localModel searchProvider persists, validates key and CLI readiness, and resets to null if unavailable', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-local-search-pref-')));
  const service = new InternetService(dir, []);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  let claudeReady = false;
  const fakeClaude = {
    id: 'claude-code',
    name: 'Claude Code',
    status: async () => ({
      id: 'claude-code', name: 'Claude Code', provider: 'Anthropic', dataUrl: 'https://anthropic.com',
      ready: claudeReady, version: '2.1.305', method: 'subscription', plan: 'max', versionChecked: true, problem: claudeReady ? null : 'Not signed in.',
    }),
    async *turn() { /* unused */ },
    search: async () => ({ results: [], cost: 'No charge per search.' }),
  };
  const agent = new Agent(service, { runtimes: [fakeClaude] });

  // Selecting brave without a saved Brave key, or claude when signed out, is rejected cleanly.
  await assert.rejects(
    () => agent.updateLocalModelConfig({ baseUrl: 'http://127.0.0.1:1234/v1', searchProvider: 'brave' }),
    err => err.field === 'searchProvider' && /Brave Search API key/.test(err.message),
  );
  await assert.rejects(
    () => agent.updateLocalModelConfig({ baseUrl: 'http://127.0.0.1:1234/v1', searchProvider: 'claude' }),
    err => err.field === 'searchProvider' && /Sign in to Claude Code/.test(err.message),
  );

  service.credentialSet('brave.apiKey', 'synthetic-brave-key-123456');
  service.credentialSet('perplexity.apiKey', 'synthetic-perplexity-key-123456');
  await agent.updateLocalModelConfig({ baseUrl: 'http://127.0.0.1:1234/v1', searchProvider: 'brave' });
  const cfg = await agent.localModelConfig();
  assert.equal(cfg.searchProvider, 'brave');
  assert.deepEqual(cfg.configuredSearchProviders.map(p => p.id), ['brave', 'perplexity']);
  assert.equal(JSON.stringify(cfg).includes('synthetic-brave-key-123456'), false);

  // Removing Brave key resets effective searchProvider to null (never silently switches to Perplexity).
  service.credentialRemove('brave.apiKey');
  assert.equal(service.localModelEffectiveSearchProvider(), null);
  assert.equal((await agent.localModelConfig()).searchProvider, null);
  assert.deepEqual((await agent.localModelConfig()).configuredSearchProviders.map(p => p.id), ['perplexity']);

  // Once Claude Code is signed in, it appears as a subscription search option and can be chosen as default.
  claudeReady = true;
  const withClaude = await agent.updateLocalModelConfig({ baseUrl: 'http://127.0.0.1:1234/v1', searchProvider: 'claude' });
  assert.equal(withClaude.searchProvider, 'claude');
  const claudeOpt = withClaude.configuredSearchProviders.find(p => p.id === 'claude');
  assert.ok(claudeOpt);
  assert.match(claudeOpt.name, /Claude Code \(subscription\)/);

  // Signing out of Claude Code resets effective searchProvider back to null (never falls back to Perplexity).
  claudeReady = false;
  assert.equal((await agent.localModelConfig()).searchProvider, null);
});

test('LocalModelRuntime loop breaker removes web_search after pending and any tool after two refusals', async t => {
  const seenToolLists = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenToolLists.push((payload.tools ?? []).map(entry => entry.function.name));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const step = seenToolLists.length;
    if (step === 1) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"provider":"brave","query":"topic"}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
    } else if (step === 2 || step === 3) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${step}`, function: { name: 'items_list', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Approve the card below.' }, finish_reason: 'stop' }] })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const runtime = new LocalModelRuntime({
    source: {
      config: () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'qwen3.6-35b-a3b', searchProvider: 'brave', endpointId: 'ep', generation: 1 }),
      apiKey: () => ({ value: undefined, configured: false, locked: false, unreadable: false }),
      generation: () => 1,
    },
  });
  const tools = [
    { name: 'web_search', description: 'Search', inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'cost' },
    { name: 'items_list', description: 'List', inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'none' },
  ];
  let out = '';
  for await (const event of runtime.turn({
    system: 'Test',
    prompt: 'Search',
    model: 'qwen3.6-35b-a3b',
    tools,
    localHint: { scopeKind: null, userText: 'Search', configuredSearchProviders: ['brave'], defaultSearchProvider: 'brave' },
    callTool: async name => (name === 'web_search' ? { status: 'pending' } : { status: 'refused', reason: 'Nope' }),
  }, AbortSignal.timeout(5_000))) {
    if (event.type === 'text') out += event.text;
  }
  assert.equal(out, 'Approve the card below.');
  assert.deepEqual(seenToolLists, [
    ['web_search', 'items_list'],
    ['items_list'],
    ['items_list'],
    [],
  ]);
});
