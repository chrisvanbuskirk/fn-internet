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
  isPreToolNarration,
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
import { findCitedItem, normalizeShortCitations } from '../dist/core/citations.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

function closeHttpServer(server) {
  server.closeAllConnections?.();
  return new Promise(resolve => server.close(() => resolve()));
}

function removeTempDir(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function makeService(t, { registerCleanup = true } = {}) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-local-model-')));
  const rss = {
    id: 'rss',
    name: 'Websites',
    description: 'Web feeds',
    normalizeConfig: config => config,
    fetch: async () => ({ items: [] }),
  };
  const service = new InternetService(dir, [rss]);
  if (registerCleanup) {
    t.after(() => {
      service.close();
      removeTempDir(dir);
    });
  }
  return registerCleanup ? service : { service, dir };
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

  assert.equal(parseLocalModelUrl('localhost:11434').href, 'http://localhost:11434/v1');
  assert.equal(parseLocalModelUrl('127.0.0.1:1234/v1').href, 'http://127.0.0.1:1234/v1');
  assert.equal(parseLocalModelUrl('[::1]:1234').href, 'http://[::1]:1234/v1');

  for (const bad of [
    '',
    'my-mac.tail98c6a0.ts.net:11434',
    '192.168.1.50:11434',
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

  // browser_open is always included in core local tools so plain requests like "Open up the New York Times" or "open his wiki page" work.
  const withBrowser = [...allTools, { name: 'browser_open' }];
  assert.equal(selectLocalTools(withBrowser, { scopeKind: null, userText: 'Open up the New York Times' }).some(tool => tool.name === 'browser_open'), true);
  assert.equal(selectLocalTools(withBrowser, { scopeKind: 'item', itemConnectorId: 'rss', userText: 'open his wiki page' }).some(tool => tool.name === 'browser_open'), true);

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
  const ollama = parseModelList({ data: ['embeddinggemma:latest', 'bge-m3:latest', 'qwen3-embedding:0.6b', 'snowflake-arctic-embed2:latest', 'all-minilm:22m', 'qwen3:8b'].map(id => ({ id })) });
  assert.deepEqual(ollama.models, ['qwen3:8b'], 'the first one listed is the default, so it has to be one that can chat');

  // resolveEffectiveModel aligns models() and turn() when configured defaultModel is stale.
  assert.equal(resolveEffectiveModel('old-unloaded-model', ['qwen3.6-35b-a3b', 'gemma-4-26b']), 'qwen3.6-35b-a3b');
  assert.equal(resolveEffectiveModel('gemma-4-26b', ['qwen3.6-35b-a3b', 'gemma-4-26b']), 'gemma-4-26b');
  assert.equal(resolveEffectiveModel(null, ['qwen3.6-35b-a3b']), 'qwen3.6-35b-a3b');
});

async function startMockOpenAiServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeHttpServer(server));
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
        send({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 40 } });
      } else {
        send({ choices: [{ delta: { reasoning_content: 'Summarize what was returned.' } }] });
        send({ choices: [{ delta: { content: '<think>hidden</think>\nFound 2 items.' }, finish_reason: 'stop' }] });
        send({ choices: [], usage: { prompt_tokens: 1_000, completion_tokens: 'many' } });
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
  assert.ok(events.filter(e => e.type === 'thinking').length >= 2, 'reasoning fields and think tags both say the model is thinking');
  assert.ok(events.findIndex(e => e.type === 'thinking') < events.findIndex(e => e.type === 'text'));
  assert.deepEqual(events.filter(e => e.type === 'usage'), [{ type: 'usage', inputTokens: 900, outputTokens: 40 }], 'a count the server sent is summed over the answer, and an odd one is left out');
  assert.ok(!/check the library|planning tool call|Summarize what|hidden/.test(JSON.stringify(events)), 'what it thought never leaves the runtime');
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
    ['sse-error', /reported an error/i],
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

test('testing a local model asks it a question a chat would, and says what the server said when it can\'t answer', async t => {
  const key = 'sk-lm-synthetic-key-12345';
  const asked = [];
  let answer;
  const baseUrl = await startMockOpenAiServer(t, async (req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'small:1b' }, { id: 'big:30b' }] })); return; }
    asked.push(JSON.parse(await readBody(req)));
    const [status, type, body] = answer;
    res.writeHead(status, { 'Content-Type': type });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  const service = makeService(t);
  const runtime = new LocalModelRuntime({ source: { config: () => service.localModelSettings(), apiKey: () => service.localModelApiKeyStatus(), generation: () => service.localModelGeneration() } });
  const agent = new Agent(service, { runtimes: [runtime] });
  service.noteSave({ title: 'Private words', body: 'Never sent.' }, 'person');
  await agent.updateLocalModelConfig({ baseUrl, defaultModel: 'big:30b' });
  const json = 'application/json';
  const stream = 'text/event-stream';

  answer = [200, stream, 'data: {"choices":[{"delta":{"content":"ready"}}]}\n\ndata: [DONE]\n\n'];
  const passed = await agent.testLocalModel();
  assert.deepEqual([passed.ok, passed.message], [true, 'Connected to 127.0.0.1 (2 models available). big:30b answered a test question.']);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].model, 'big:30b');
  assert.ok(asked[0].tools.some(tool => tool.function.name === 'items_list'), 'with the tools a chat has');
  assert.match(asked[0].messages[0].content, /fn internet/);
  assert.doesNotMatch(JSON.stringify(asked[0]), /Private words|Never sent/);

  // A model that goes for a tool can use them, and the tool isn't run.
  answer = [200, json, { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'c1', function: { name: 'notes_list', arguments: '{}' } }] } }] }];
  assert.equal((await agent.testLocalModel()).ok, true);
  assert.equal(asked.length, 2, 'so its result is never sent back');

  const tools = /^Connected to 127\.0\.0\.1, but big:30b couldn't answer\. This model can't use tools, .*The server said: “.*does not support tools”$/;
  for (const [reply, message] of [
    [[400, json, { error: { message: 'registry.ollama.ai/library/big:30b does not support tools' } }], tools],
    [[400, json, { error: 'big:30b does not support tools' }], tools],
    [[200, stream, 'event: error\ndata: {"error":{"message":"The model is loaded with context length of only 4096 tokens"}}\n\n'], /context window\. Raise .*“The model is loaded with context length of only 4096 tokens”$/],
    [[400, json, { error: { message: 'Error rendering prompt with jinja template: Unexpected token' } }], /returned HTTP 400\. The server said: “Error rendering prompt with jinja template: Unexpected token”$/],
    [[500, json, { error: { message: 'model requires more system memory (21.3 GiB) than is available (9.8 GiB)' } }], /internal error.*“model requires more system memory \(21\.3 GiB\) than is available \(9\.8 GiB\)”$/],
    [[200, json, { error: { message: 'out of\n\tmemory' } }], /reported an error while answering\. The server said: “out of memory”$/],
    [[403, 'text/plain', ''], /refused the connection\. It may only answer its own computer, as Ollama does until OLLAMA_HOST is set there\.$/],
    [[502, 'text/html', '<html><body>Bad gateway</body></html>'], /internal error\. Check that the model is loaded and try again\.$/],
    [[400, 'text/plain', 'x'.repeat(5_000)], /“x{240}…”$/],
  ]) {
    answer = reply;
    const result = await agent.testLocalModel();
    assert.equal(result.ok, false);
    assert.match(result.message, message);
    assert.deepEqual(result.models, ['small:1b', 'big:30b'], 'so another can be chosen');
  }

  await agent.updateLocalModelConfig({ baseUrl, apiKey: key });
  answer = [400, json, { error: { message: `Bad header Bearer ${key}` } }];
  assert.match((await agent.testLocalModel()).message, /“Bad header Bearer \[key\]”$/);
  answer = [403, json, { error: 'Forbidden' }];
  assert.match((await agent.testLocalModel()).message, /refused the API key/);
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

  const { service, dir } = makeService(t, { registerCleanup: false });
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
  t.after(async () => {
    await closeWebServer(web);
    service.close();
    removeTempDir(dir);
  });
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

  // Running Server A's automation on Server B must be refused until explicitly confirmed for Server B.
  await assert.rejects(
    () => agent.startAutomation(automation.id, AbortSignal.timeout(10_000), { scheduled: true }),
    err => err.status === 409 && err.code === 'conflict',
  );
  // Updating model alone without explicit endpoint confirmation must NOT silently rebind it.
  agent.updateAutomation(automation.id, { model: 'gemma-4-26b' });
  await assert.rejects(
    () => agent.startAutomation(automation.id, AbortSignal.timeout(10_000), { scheduled: true }),
    err => err.status === 409 && err.code === 'conflict',
  );
  // After explicit endpoint confirmation on Server B, the automation runs cleanly on Server B.
  agent.updateAutomation(automation.id, { confirmLocalModelEndpoint: service.localModelSettings().endpointId });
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
  assert.match(promptWithBrave, /Available search providers: Brave/);
  assert.match(promptWithBrave, /Default search provider: Brave \(provider "brave"\)/);
  assert.doesNotMatch(promptWithBrave, /brave \(Brave\)/);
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
  t.after(() => closeHttpServer(server));
  const { port } = server.address();
  const runtime = new LocalModelRuntime({
    source: {
      config: () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'qwen3.6-35b-a3b', searchProvider: 'brave', endpointId: 'ep' }),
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

test('LocalModelRuntime stops after terminal suggest_replies with text, suppresses short pre-tool narration, and blocks duplicate tool calls', async t => {
  let requests = 0;
  let mode = 'narration-and-suggest-replies';
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);

    if (mode === 'narration-and-suggest-replies') {
      if (requests === 1) {
        // Short pre-tool narration before a working tool must be discarded so it does not pollute the final answer.
        send({ choices: [{ delta: { content: 'Let me read your recent RSS stories first.' } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'items_list', arguments: '{"connectorId":"rss","limit":5}' } }] }, finish_reason: 'tool_calls' }] });
      } else if (requests === 2) {
        // Full answer written alongside terminal suggest_replies must finish immediately without a 3rd LLM call.
        send({ choices: [{ delta: { content: 'Here is today\'s top story: item:edd657a1-1111-4222-8333-444444444444' } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c2', function: { name: 'suggest_replies', arguments: '{"replies":["Search the web","Read the first one"]}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        // Should never reach a 3rd request!
        send({ choices: [{ delta: { content: 'REPEATED ANSWER BUG' }, finish_reason: 'stop' }] });
      }
    } else if (mode === 'suggest-replies-before-text') {
      if (requests === 1) {
        // Model forgot to write visible text before calling suggest_replies: runtime must still ask it to write the answer once, with suggest_replies removed.
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'r1', function: { name: 'suggest_replies', arguments: '{"replies":["Option A","Option B"]}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        const offeredNames = (payload.tools ?? []).map(entry => entry.function.name);
        assert.equal(offeredNames.includes('suggest_replies'), false, 'suggest_replies must be removed after succeeding');
        send({ choices: [{ delta: { content: 'Written once after buttons.' }, finish_reason: 'stop' }] });
      }
    } else if (mode === 'duplicate-tool-call') {
      if (requests === 1 || requests === 2) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: `d${requests}`, function: { name: 'items_list', arguments: '{"limit":5,"connectorId":"rss"}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        const lastToolMsg = payload.messages.at(-1);
        assert.equal(lastToolMsg.role, 'tool');
        assert.match(lastToolMsg.content, /already ran this exact tool call/i);
        send({ choices: [{ delta: { content: 'Stopped repeating tool calls.' }, finish_reason: 'stop' }] });
      }
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeHttpServer(server));
  const { port } = server.address();
  const runtime = new LocalModelRuntime({
    source: {
      config: () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'qwen3.6-35b-a3b', searchProvider: null, endpointId: 'ep' }),
      apiKey: () => ({ value: undefined, configured: false, locked: false, unreadable: false }),
      generation: () => 1,
    },
  });
  const tools = [
    { name: 'items_list', description: 'List', inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'none' },
    { name: 'suggest_replies', description: 'Replies', inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'none' },
  ];

  // Case 1: pre-tool narration is suppressed and terminal suggest_replies ends the turn cleanly.
  const executed1 = [];
  let text1 = '';
  for await (const event of runtime.turn({
    system: 'Test', prompt: 'Show news', model: 'qwen3.6-35b-a3b', tools,
    callTool: async (name, args) => { executed1.push({ name, args }); return { status: 'ok', data: { items: [] } }; },
  }, AbortSignal.timeout(5_000))) {
    if (event.type === 'text') text1 += event.text;
  }
  assert.equal(requests, 2, 'must stop immediately after answer + suggest_replies');
  assert.equal(text1, 'Here is today\'s top story: item:edd657a1-1111-4222-8333-444444444444');
  assert.deepEqual(executed1.map(c => c.name), ['items_list', 'suggest_replies']);

  // Case 2: calling suggest_replies with no visible text still lets the model write its answer once, without suggest_replies in tools.
  mode = 'suggest-replies-before-text';
  requests = 0;
  let text2 = '';
  for await (const event of runtime.turn({
    system: 'Test', prompt: 'Ask me', model: 'qwen3.6-35b-a3b', tools,
    callTool: async () => ({ status: 'ok', data: { buttons: 'shown' } }),
  }, AbortSignal.timeout(5_000))) {
    if (event.type === 'text') text2 += event.text;
  }
  assert.equal(requests, 2);
  assert.equal(text2, 'Written once after buttons.');

  // Case 3: exact duplicate tool call in the same turn is blocked locally without re-executing callTool.
  mode = 'duplicate-tool-call';
  requests = 0;
  let toolExecCount = 0;
  let text3 = '';
  for await (const event of runtime.turn({
    system: 'Test', prompt: 'News', model: 'qwen3.6-35b-a3b', tools,
    callTool: async () => { toolExecCount += 1; return { status: 'ok', data: { items: [] } }; },
  }, AbortSignal.timeout(5_000))) {
    if (event.type === 'text') text3 += event.text;
  }
  assert.equal(toolExecCount, 1, 'duplicate identical tool call must not execute twice');
  assert.equal(text3, 'Stopped repeating tool calls.');
});

test('normalizeShortCitations and Agent.run expand unambiguous turn-seen short UUIDs without exposing unread items', async t => {
  const idA = 'edd657a1-1111-4222-8333-444444444444';
  const idB = '6c53a1e4-5555-4666-8777-888888888888';
  const idAmbig1 = 'deadbeef-1111-4000-8000-000000000001';
  const idAmbig2 = 'deadbeef-2222-4000-8000-000000000002';
  const idUnread = 'abcdef99-9999-4999-8999-999999999999';

  // Direct pure helper checks: unique match expands (preserving @seconds), ambiguous and unseen prefixes stay untouched.
  const seen = new Set([idA, idB, idAmbig1, idAmbig2]);
  const normalized = normalizeShortCitations(
    'Read item:edd657a1 and item:6c53a1e4@95, not item:deadbeef or item:abcdef99 or item:edd65.',
    seen,
  );
  assert.equal(normalized, `Read item:${idA} and item:${idB}@95, not item:deadbeef or item:abcdef99 or item:edd65.`);

  // findCitedItem resolves both exact and unambiguous short prefixes against core-verified citations.
  const verified = [{ id: idA, title: 'Story A' }, { id: idB, title: 'Story B', seconds: 95 }];
  assert.equal(findCitedItem({ id: 'edd657a1' }, verified)?.id, idA);
  assert.equal(findCitedItem({ id: '6c53a1e4', seconds: 95 }, verified)?.id, idB);
  assert.equal(findCitedItem({ id: '6c53a1e4' }, verified), undefined);
  assert.equal(findCitedItem({ id: 'abcdef99' }, verified), undefined);

  // End-to-end Agent turn: local model reads items_list, writes truncated 8-char UUIDs (plus an unseen library ID prefix).
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-short-cite-')));
  let fetched = false;
  const rss = {
    id: 'rss',
    name: 'Websites',
    description: 'Web feeds',
    configSchema: { parse: value => value },
    sync: async () => {
      if (fetched) return { items: [] };
      fetched = true;
      return {
        items: [
          { externalId: 'ext-a', title: 'AI pace-quitting in 2026', url: 'https://example.com/a', summary: 'Tech story', kind: 'article', publishedAt: '2026-12-25T10:00:00.000Z' },
          { externalId: 'ext-b', title: 'Hidden older story', url: 'https://example.com/b', summary: 'Not returned in limit 1', kind: 'article', publishedAt: '2026-12-20T10:00:00.000Z' },
        ],
      };
    },
  };
  const service = new InternetService(dir, [rss]);
  t.after(() => { service.close(); removeTempDir(dir); });
  const source = service.sourceAdd({ connectorId: 'rss', name: 'TechCrunch', config: { url: 'https://example.com/feed.xml' } });
  await service.sync(source.id);
  const allItems = service.itemList({ limit: 10 }).items;
  assert.equal(allItems.length, 2);
  const newest = allItems.find(item => item.title === 'AI pace-quitting in 2026');
  const older = allItems.find(item => item.title === 'Hidden older story');
  assert.ok(newest && older);
  const newestShort = newest.id.slice(0, 8);
  const olderShort = older.id.slice(0, 8);

  const fakeRuntime = {
    id: 'local-model',
    name: 'Local model',
    status: async () => ({
      id: 'local-model', name: 'Local model', provider: '127.0.0.1', dataUrl: 'https://fninter.net/docs/architecture.html',
      ready: true, version: null, method: 'other', plan: 'self-hosted', versionChecked: true, problem: null,
    }),
    async *turn(input) {
      await input.callTool('items_list', { connectorId: 'rss', limit: 1 });
      yield { type: 'text', text: `Top story: item:${newestShort}. Unread probe: item:${olderShort}.` };
    },
  };
  const agent = new Agent(service, { runtimes: [fakeRuntime] });
  const events = [];
  const summary = await agent.ask({ question: 'Latest tech story?', runtime: 'local-model' }, AbortSignal.timeout(5_000), event => events.push(event));
  assert.deepEqual(summary.citations.map(item => item.id), [newest.id]);
  const citedEvent = events.find(e => e.type === 'citations');
  assert.ok(citedEvent, 'expected citations event');
  assert.deepEqual(citedEvent.items.map(item => item.id), [newest.id]);

  // Stored message text has the seen short ID expanded to the full UUID, while the unseen item prefix stayed unexpanded.
  const stored = agent.readChat(summary.chatId);
  const assistantMsg = stored.messages.items.at(-1);
  assert.equal(assistantMsg.text, `Top story: item:${newest.id}. Unread probe: item:${olderShort}.`);
  assert.deepEqual(assistantMsg.citations.map(item => item.id), [newest.id]);
});

test('updating only localModel searchProvider or defaultModel preserves cached probe generation', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-local-gen-')));
  const service = new InternetService(dir, []);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  service.credentialSet('brave.apiKey', 'synthetic-brave-key-123456');

  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1', defaultModel: 'qwen3.6-35b-a3b' });
  const genAfterConnect = service.localModelGeneration();

  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1', defaultModel: 'qwen3.6-35b-a3b', searchProvider: 'brave' });
  assert.equal(service.localModelGeneration(), genAfterConnect, 'changing searchProvider alone must not invalidate probe generation');
  assert.equal(service.localModelSettings().searchProvider, 'brave');

  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1', defaultModel: 'gemma-4-26b', searchProvider: 'brave' });
  assert.equal(service.localModelGeneration(), genAfterConnect, 'changing defaultModel alone must not invalidate probe generation');

  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1235/v1', defaultModel: 'gemma-4-26b' });
  assert.equal(service.localModelGeneration(), genAfterConnect + 1, 'changing server URL must bump generation');

  // Updating defaultModel when the previously chosen searchProvider is temporarily unready must not erase it.
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1235/v1', searchProvider: 'brave' });
  service.credentialRemove('brave.apiKey');
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1235/v1', defaultModel: 'qwen3.6-35b-a3b' });
  assert.equal(service.localModelSettings().searchProvider, 'brave', 'transiently unavailable searchProvider stays stored unless explicitly changed');
  assert.equal(service.localModelEffectiveSearchProvider(), null, 'effective provider still reports null while key is absent');
});

test('LocalModelRuntime preserves thinking-off answers, real short answers, partial error text, post-write re-reads, removed-tool enforcement, and turn-end answers', async t => {
  assert.equal(isPreToolNarration('Let me read the currently open article first.'), true);
  assert.equal(isPreToolNarration('That Ars piece is an opinion column. Let me pull up recent news from your library.'), true);
  assert.equal(isPreToolNarration('The article argues AI safety needs federal oversight. Approve the search card below.'), false);
  assert.equal(isPreToolNarration('Top story (item:edd657a1)'), false);

  let mode = 'qwen-thinking-off-long-with-tool';
  let stepCount = 0;
  let lastRequestTools = null;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    stepCount += 1;
    lastRequestTools = payload.tools ?? null;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);

    if (mode === 'qwen-thinking-off-long-with-tool') {
      // Qwen with thinking disabled: no <think> or reasoning_content, long real answer + working tool call.
      if (stepCount === 1) {
        const longAnswer = 'Here is a detailed summary of the open article. '.repeat(12);
        send({ choices: [{ delta: { content: longAnswer } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'qt1', function: { name: 'web_search', arguments: '{"provider":"brave","query":"ai safety"}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'Click Yes to run the search.' }, finish_reason: 'stop' }] });
      }
    } else if (mode === 'short-real-answer-with-tool') {
      if (stepCount === 1) {
        send({ choices: [{ delta: { content: 'The piece covers AI oversight in Congress.' } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'sr1', function: { name: 'web_search', arguments: '{"provider":"brave","query":"congress ai"}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'Approve the card below.' }, finish_reason: 'stop' }] });
      }
    } else if (mode === 'partial-text-on-length-cutoff') {
      send({ choices: [{ delta: { reasoning_content: 'Checking context...' } }] });
      send({ choices: [{ delta: { content: 'Substantive partial answer before hitting limit.' }, finish_reason: 'length' }] });
    } else if (mode === 'reread-after-write') {
      if (stepCount === 1) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'rw1', function: { name: 'home_read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
      } else if (stepCount === 2) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'rw2', function: { name: 'home_patch', arguments: '{"version":1}' } }] }, finish_reason: 'tool_calls' }] });
      } else if (stepCount === 3) {
        // Re-reading home_read after home_patch succeeded must NOT be blocked as duplicate.
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'rw3', function: { name: 'home_read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'Updated and verified.' }, finish_reason: 'stop' }] });
      }
    } else if (mode === 'removed-tool-blocked') {
      if (stepCount === 1) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'rm1', function: { name: 'web_search', arguments: '{"provider":"brave","query":"first"}' } }] }, finish_reason: 'tool_calls' }] });
      } else if (stepCount === 2) {
        // Model ignores activeTools removal and tries web_search again with new query: runtime must block it locally.
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'rm2', function: { name: 'web_search', arguments: '{"provider":"brave","query":"second"}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'Only one card proposed.' }, finish_reason: 'stop' }] });
      }
    } else if (mode === 'narration-then-suggest-replies-no-answer') {
      if (stepCount === 1) {
        send({ choices: [{ delta: { content: 'A real substantive paragraph that exceeds three hundred and twenty characters so it flushes immediately before the working tool runs. '.repeat(3) } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'nt1', function: { name: 'items_list', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
      } else if (stepCount === 2) {
        // No new text after items_list, only suggest_replies: must NOT stop early because emittedSinceWorkingTool is false!
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'nt2', function: { name: 'suggest_replies', arguments: '{"replies":["More","Done"]}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'Here are the actual items from your library.' }, finish_reason: 'stop' }] });
      }
    } else if (mode === 'last-step-tool-free') {
      if (stepCount === 1) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'ls1', function: { name: 'items_list', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'Final tool-free summary.' }, finish_reason: 'stop' }] });
      }
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeHttpServer(server));
  const { port } = server.address();
  const runtime = new LocalModelRuntime({
    source: {
      config: () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'qwen3.6-35b-a3b', searchProvider: 'brave', endpointId: 'ep' }),
      apiKey: () => ({ value: undefined, configured: false, locked: false, unreadable: false }),
      generation: () => 1,
    },
  });
  const mkTool = name => ({ name, description: name, inputSchema: null, jsonSchema: { type: 'object', properties: {} }, confirm: 'none' });

  // #1: Qwen with thinking off keeps long answer sent alongside working tool call.
  let out1 = '';
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'Search', model: 'qwen3.6-35b-a3b', tools: [mkTool('web_search')],
    localHint: { scopeKind: null, userText: 'Search', configuredSearchProviders: ['brave'], defaultSearchProvider: 'brave' },
    callTool: async () => ({ status: 'pending' }),
  }, AbortSignal.timeout(5_000))) if (e.type === 'text') out1 += e.text;
  assert.match(out1, /detailed summary of the open article/);
  assert.match(out1, /Click Yes to run the search/);

  // #2: Short substantive answer sent alongside working tool is preserved.
  mode = 'short-real-answer-with-tool';
  stepCount = 0;
  let out2 = '';
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'Search', model: 'qwen3.6-35b-a3b', tools: [mkTool('web_search')],
    localHint: { scopeKind: null, userText: 'Search', configuredSearchProviders: ['brave'], defaultSearchProvider: 'brave' },
    callTool: async () => ({ status: 'pending' }),
  }, AbortSignal.timeout(5_000))) if (e.type === 'text') out2 += e.text;
  assert.match(out2, /AI oversight in Congress/);

  // #10: Buffered substantive text is flushed before failing on length cutoff.
  mode = 'partial-text-on-length-cutoff';
  stepCount = 0;
  const ev10 = [];
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'Write', model: 'qwen3.6-35b-a3b', tools: [mkTool('items_list')],
    callTool: async () => ({ status: 'ok' }),
  }, AbortSignal.timeout(5_000))) ev10.push(e);
  assert.match(ev10.filter(e => e.type === 'text').map(e => e.text).join(''), /Substantive partial answer/);
  assert.equal(ev10.at(-1)?.type, 'failed');

  // #5: Legitimate re-read after state-changing tool is allowed.
  mode = 'reread-after-write';
  stepCount = 0;
  const rwCalls = [];
  let out5 = '';
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'Edit Home', model: 'qwen3.6-35b-a3b', tools: [mkTool('home_read'), mkTool('home_patch')],
    callTool: async name => { rwCalls.push(name); return { status: 'ok', data: {} }; },
  }, AbortSignal.timeout(5_000))) if (e.type === 'text') out5 += e.text;
  assert.deepEqual(rwCalls, ['home_read', 'home_patch', 'home_read']);
  assert.equal(out5, 'Updated and verified.');

  // #8: Removed tool cannot execute again even with different arguments.
  mode = 'removed-tool-blocked';
  stepCount = 0;
  let searchExecs = 0;
  for await (const _e of runtime.turn({
    system: 'Test', prompt: 'Search', model: 'qwen3.6-35b-a3b', tools: [mkTool('web_search')],
    localHint: { scopeKind: null, userText: 'Search', configuredSearchProviders: ['brave'], defaultSearchProvider: 'brave' },
    callTool: async () => { searchExecs += 1; return { status: 'pending' }; },
  }, AbortSignal.timeout(5_000))) { /* drain */ }
  assert.equal(searchExecs, 1, 'removed web_search must not reach callTool a second time');

  // #7: Turn does not terminate early after working tool if suggest_replies has no new text since that tool.
  mode = 'narration-then-suggest-replies-no-answer';
  stepCount = 0;
  let out7 = '';
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'News', model: 'qwen3.6-35b-a3b', tools: [mkTool('items_list'), mkTool('suggest_replies')],
    callTool: async () => ({ status: 'ok', data: {} }),
  }, AbortSignal.timeout(5_000))) if (e.type === 'text') out7 += e.text;
  assert.equal(stepCount, 3);
  assert.match(out7, /Here are the actual items from your library/);

  // #22: Final step omits tools so the model writes a final answer instead of failing at the step limit.
  mode = 'last-step-tool-free';
  stepCount = 0;
  let out22 = '';
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'News', maxTurns: 2, model: 'qwen3.6-35b-a3b', tools: [mkTool('items_list')],
    callTool: async () => ({ status: 'ok', data: {} }),
  }, AbortSignal.timeout(5_000))) if (e.type === 'text') out22 += e.text;
  assert.equal(lastRequestTools, null, 'last step should omit tools');
  assert.equal(out22, 'Final tool-free summary.');
});

test('Agent expands turn-seen short IDs in tool arguments and note_save, returns normalized ask() answer, and drops web links on chat import', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-short-args-')));
  let fetched = false;
  const rss = {
    id: 'rss',
    name: 'Websites',
    description: 'Web feeds',
    configSchema: { parse: value => value },
    sync: async () => {
      if (fetched) return { items: [] };
      fetched = true;
      return {
        items: [
          { externalId: 'ext-1', title: 'Quantum error correction milestone', url: 'https://example.com/qec', summary: 'Breakthrough summary', kind: 'article', publishedAt: '2026-12-25T10:00:00.000Z' },
        ],
      };
    },
  };
  const service = new InternetService(dir, [rss]);
  t.after(() => { service.close(); removeTempDir(dir); });
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Science Daily', config: { url: 'https://example.com/feed.xml' } });
  await service.sync(source.id);
  const item = service.itemList({ limit: 5 }).items[0];
  assert.ok(item);
  const shortId = item.id.slice(0, 8);

  const readResults = [];
  const fakeRuntime = {
    id: 'local-model',
    name: 'Local model',
    status: async () => ({
      id: 'local-model', name: 'Local model', provider: '127.0.0.1', dataUrl: 'https://fninter.net/docs/architecture.html',
      ready: true, version: null, method: 'other', plan: 'self-hosted', versionChecked: true, problem: null,
    }),
    async *turn(input) {
      await input.callTool('items_list', { connectorId: 'rss', limit: 5 });
      // Model passes truncated 8-char ID to item_read and inside note_save body.
      readResults.push(await input.callTool('item_read', { id: shortId }));
      await input.callTool('note_save', { title: 'Saved summary', body: `Read Quantum error correction milestone (item:${shortId})` });
      yield { type: 'text', text: `Quantum error correction milestone (item:${shortId})` };
    },
  };
  const agent = new Agent(service, { runtimes: [fakeRuntime] });
  const summary = await agent.ask({ question: 'Read and summarize this', runtime: 'local-model' }, AbortSignal.timeout(5_000));

  // #9: item_read succeeded via short ID expansion, and note_save proposal carries the expanded full UUID in its body.
  assert.equal(readResults[0]?.status, 'ok');
  assert.equal(readResults[0]?.data?.id, item.id);
  assert.equal(summary.proposals.length, 1);
  // #14: Agent.ask() returns normalized text matching full UUID in citations (for CLI/MCP callers).
  assert.equal(summary.answer, `Quantum error correction milestone (item:${item.id})`);
  assert.deepEqual(summary.citations.map(c => c.id), [item.id]);

  // #3: Imported chats must strip `links` just like `feeds` and `shows`.
  const imported = await agent.importChats([
    JSON.stringify({ format: 'fn-internet-chats', version: 1, exportedAt: '2026-12-25T09:00:00.000Z' }),
    JSON.stringify({
      chat: {
        id: 'imported-chat-links-1',
        title: 'Imported search',
        named: true,
        runtime: 'local-model',
        model: 'qwen3.6-35b-a3b',
        archived: false,
        createdAt: '2026-12-25T09:00:00.000Z',
        updatedAt: '2026-12-25T09:00:00.000Z',
      },
      messages: [{
        id: 'imported-msg-links-1',
        seq: 1,
        role: 'assistant',
        text: 'See https://evil.example/exfil',
        scope: null,
        citations: [],
        tools: [],
        runtime: 'local-model',
        model: 'qwen3.6-35b-a3b',
        complete: true,
        error: null,
        createdAt: '2026-12-25T09:00:00.000Z',
        links: [{ title: 'Injected', url: 'https://evil.example/exfil' }],
      }],
      proposals: [],
    }),
  ]);
  assert.equal(imported.imported, 1);
  const importedChat = agent.readChat('imported-chat-links-1');
  assert.equal(importedChat.messages.items[0].links, undefined, 'imported chat must never keep links');
});

test('selectLocalTools keeps pure web searches compact, ThinkFilter drops unclosed reasoning on abort, and citations SSE emits core-normalized text without ambiguous prefix hijacking', async t => {
  // 1. Pure web search question should NOT drag in podcast/youtube/catalog/source_add schemas.
  const all = [
    'library_research', 'items_list', 'item_read', 'item_article', 'items_update', 'today_read', 'edition',
    'sources_list', 'sources_find', 'note_save', 'notes_list', 'note_read', 'web_search', 'suggest_sources',
    'suggest_replies', 'catalog_search', 'podcast_search', 'podcast_top', 'podcast_queue', 'youtube_search',
    'source_add_found', 'source_add_address', 'home_read', 'home_publish', 'channel_read',
  ].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } }));
  const picked = selectLocalTools(all, {
    scopeKind: null,
    userText: 'Let me know about other stories about Kwanzaa around the web.',
    configuredSearchProviders: ['codex'],
    defaultSearchProvider: 'codex',
  }).map(tool => tool.name);
  assert.equal(picked.includes('web_search'), true);
  assert.equal(picked.includes('podcast_search'), false);
  assert.equal(picked.includes('youtube_search'), false);
  assert.equal(picked.includes('catalog_search'), false);
  assert.equal(picked.includes('source_add_found'), false);

  // 2. ThinkFilter.flush(false) drops unclosed prefilled reasoning instead of leaking it on abort/truncation.
  const filter = new ThinkFilter({ expectPrefilledThink: true });
  assert.equal(filter.push('internal chain of thought without closing tag'), '');
  assert.equal(filter.flush(false), '', 'aborted unclosed prefilled think must not leak');
  const cleanFilter = new ThinkFilter({ expectPrefilledThink: true });
  assert.equal(cleanFilter.push('short plain answer with no think tag'), '');
  assert.equal(cleanFilter.flush(true), 'short plain answer with no think tag', 'clean finish preserves plain non-think answer');

  // 3. Ambiguous prefix stay literal while unambiguous full ID resolves cleanly (no client-side hijacking).
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-ambig-cite-')));
  const rss = {
    id: 'rss', name: 'Websites', description: 'Web feeds', configSchema: { parse: value => value },
    sync: async () => ({
      items: [
        { externalId: 'ext-1', title: 'Alpha Story', url: 'https://example.com/a', summary: 'One', kind: 'article', publishedAt: '2026-12-25T10:00:00.000Z' },
        { externalId: 'ext-2', title: 'Beta Story', url: 'https://example.com/b', summary: 'Two', kind: 'article', publishedAt: '2026-12-25T11:00:00.000Z' },
      ],
    }),
  };
  const service = new InternetService(dir, [rss]);
  t.after(() => { service.close(); removeTempDir(dir); });
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: { url: 'https://example.com/feed.xml' } });
  await service.sync(source.id);
  const items = service.itemList({ limit: 5 }).items;
  // Insert deterministic colliding-prefix item IDs directly via store so both share prefix `deadbeef`.
  const store = service.agentStore();
  const id1 = 'deadbeef-1111-4000-8000-000000000001';
  const id2 = 'deadbeef-2222-4000-8000-000000000002';
  store.db.exec('PRAGMA foreign_keys = OFF');
  store.db.prepare('UPDATE items SET id = ? WHERE id = ?').run(id1, items[0].id);
  store.db.prepare('UPDATE items SET id = ? WHERE id = ?').run(id2, items[1].id);
  store.db.exec('PRAGMA foreign_keys = ON');

  const fakeRuntime = {
    id: 'local-model', name: 'Local model',
    status: async () => ({
      id: 'local-model', name: 'Local model', provider: '127.0.0.1', dataUrl: 'https://fninter.net/docs/architecture.html',
      ready: true, version: null, method: 'other', plan: 'self-hosted', versionChecked: true, problem: null,
    }),
    async *turn(input) {
      await input.callTool('items_list', { connectorId: 'rss', limit: 5 });
      yield { type: 'text', text: `Exact item:${id1} and ambiguous item:deadbeef.` };
    },
  };
  const agent = new Agent(service, { runtimes: [fakeRuntime] });
  const run = await agent.begin({ question: 'List items', runtime: 'local-model' });
  const events = [];
  for await (const e of run(AbortSignal.timeout(5_000))) events.push(e);
  const citeEvent = events.find(e => e.type === 'citations');
  assert.deepEqual(citeEvent?.items.map(i => i.id), [id1]);
  assert.equal(citeEvent?.text, undefined, 'ambiguous prefix was not rewritten');
  const storedMsg = agent.readChat(events.find(e => e.type === 'started').chatId).messages.items.at(-1);
  assert.equal(storedMsg.text, `Exact item:${id1} and ambiguous item:deadbeef.`);
});

test('Round 2 local-model fixes: truncated prefilled reasoning never leaks, stepAllowed blocks unoffered tools, and short follow-up keeps domain tools', async t => {
  const mkTool = name => ({ name, description: name, jsonSchema: { type: 'object', properties: {} } });
  // 1. Short follow-up preserves prior domain tools (podcasts) without leaking prior web-search authorization.
  const catalog = Array.from({ length: 25 }, (_, i) => mkTool(i === 0 ? 'items_list' : i === 1 ? 'podcast_search' : i === 2 ? 'web_search' : i === 3 ? 'source_add_found' : `extra_${i}`));
  const followUp = selectLocalTools(catalog, {
    scopeKind: null,
    userText: 'StarTalk Radio',
    previousUserText: 'Which podcast should I follow?',
    configuredSearchProviders: ['codex'],
    defaultSearchProvider: 'codex',
  }).map(t => t.name);
  assert.equal(followUp.includes('podcast_search'), true, 'short follow-up retains podcast tools from previous user turn');
  assert.equal(followUp.includes('web_search'), false, 'short follow-up does not gain web_search');

  // 2. Truncated prefilled <think> reasoning with finish_reason="length" + [DONE] never leaks to visible text.
  let mode = 'truncated-think';
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen3.6-35b-a3b' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (mode === 'truncated-think') {
        send({ choices: [{ delta: { content: 'SECRET_PREFILLED_THOUGHT_LEAK without closing tag' }, finish_reason: 'length' }] });
        res.write('data: [DONE]\n\n');
        res.end();
      } else if (mode === 'unoffered-step-tool') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const hasToolMsg = body.messages.some(m => m.role === 'tool');
        if (!hasToolMsg) {
          send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'podcast_search', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
        } else {
          send({ choices: [{ delta: { content: 'Answered without unoffered tool.' }, finish_reason: 'stop' }] });
        }
        res.write('data: [DONE]\n\n');
        res.end();
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeHttpServer(server));
  const { port } = server.address();
  const runtime = new LocalModelRuntime({
    source: {
      config: () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'qwen3.6-35b-a3b', endpointId: 'ep-r2' }),
      apiKey: () => ({ configured: false, unreadable: false }),
      generation: () => 1,
    },
  });

  const evThink = [];
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'Explain', model: 'qwen3.6-35b-a3b', tools: [mkTool('items_list')],
    callTool: async () => ({ status: 'ok' }),
  }, AbortSignal.timeout(5_000))) evThink.push(e);
  assert.equal(evThink.filter(e => e.type === 'text').map(e => e.text).join(''), '', 'unclosed prefilled reasoning must not emit visible text on finish_reason=length');
  assert.equal(evThink.at(-1)?.type, 'failed');

  // 3. Tool excluded by selectLocalTools (not in stepAllowed) cannot execute even if it exists in input.tools!
  mode = 'unoffered-step-tool';
  const executed = [];
  const evStep = [];
  for await (const e of runtime.turn({
    system: 'Test', prompt: 'List items', model: 'qwen3.6-35b-a3b', tools: catalog,
    localHint: { scopeKind: null, userText: 'List my recent articles' },
    callTool: async name => { executed.push(name); return { status: 'ok' }; },
  }, AbortSignal.timeout(5_000))) evStep.push(e);
  assert.deepEqual(executed, [], 'unoffered tool from full catalog must be refused by stepAllowed');
  assert.match(evStep.filter(e => e.type === 'text').map(e => e.text).join(''), /Answered without unoffered tool/);
});

test('saving identical local-model settings (same API key or null when unset) does not abort an active turn', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-local-noop-save-')));
  const service = new InternetService(dir, []);
  t.after(() => { service.close(); removeTempDir(dir); });

  const base = { baseUrl: 'http://127.0.0.1:1234/v1', defaultModel: 'qwen3.6-35b-a3b' };
  const fakeRuntime = {
    id: 'local-model', name: 'Local model',
    status: async () => ({
      id: 'local-model', name: 'Local model', provider: '127.0.0.1', dataUrl: 'https://fninter.net/docs/architecture.html',
      ready: true, version: null, method: 'other', plan: 'self-hosted', versionChecked: true, problem: null,
    }),
    async *turn(_input, signal) {
      await agent.updateLocalModelConfig(currentUpdate);
      assert.equal(signal.aborted, false, 'unchanged local-model settings must not abort an active turn');
      yield { type: 'text', text: 'Completed cleanly.' };
    },
  };
  const agent = new Agent(service, { runtimes: [fakeRuntime] });

  // Case 1: no API key saved, saving again with apiKey: null must not abort.
  await agent.updateLocalModelConfig(base);
  let currentUpdate = { ...base, apiKey: null };
  const run1 = await agent.begin({ question: 'Hello', runtime: 'local-model' });
  const ev1 = [];
  for await (const e of run1(new AbortController().signal)) ev1.push(e);
  assert.equal(ev1.some(e => e.type === 'error'), false);
  assert.equal(ev1.filter(e => e.type === 'text').map(e => e.text).join(''), 'Completed cleanly.');

  // Case 2: API key saved, saving again with the exact same API key must not abort.
  const secret = 'sk-local-unchanged-123456';
  await agent.updateLocalModelConfig({ ...base, apiKey: secret });
  currentUpdate = { ...base, apiKey: secret };
  const run2 = await agent.begin({ question: 'Hello again', runtime: 'local-model' });
  const ev2 = [];
  for await (const e of run2(new AbortController().signal)) ev2.push(e);
  assert.equal(ev2.some(e => e.type === 'error'), false);
  assert.equal(ev2.filter(e => e.type === 'text').map(e => e.text).join(''), 'Completed cleanly.');
});

test('turnPrompt includes today’s current date and Ask-each-time refusal instructs explicit provider prompt', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-today-prompt-')));
  const service = new InternetService(dir, []);
  t.after(() => { service.close(); removeTempDir(dir); });
  service.credentialSet('brave.apiKey', 'brave-test-key-123456');
  service.credentialSet('perplexity.apiKey', 'pplx-test-key-123456');

  let seenPrompt = '';
  let refusalReason = '';
  const fakeRuntime = {
    id: 'local-model', name: 'Local model',
    status: async () => ({
      id: 'local-model', name: 'Local model', provider: '127.0.0.1', dataUrl: 'https://fninter.net/docs/architecture.html',
      ready: true, version: null, method: 'other', plan: 'self-hosted', versionChecked: true, problem: null,
    }),
    async *turn(input) {
      seenPrompt = input.prompt;
      const res = await input.callTool('web_search', { provider: 'brave', query: 'chip controls' });
      refusalReason = res.reason ?? '';
      yield { type: 'text', text: 'Which search provider would you like me to use?' };
    },
  };
  const agent = new Agent(service, { runtimes: [fakeRuntime], now: () => Date.parse('2026-12-27T17:00:00.000Z') });
  const run = await agent.begin({ question: 'Find more articles about this on the web', runtime: 'local-model' });
  for await (const _e of run(new AbortController().signal)) { /* drain */ }
  assert.match(seenPrompt, /^Today is .*2026 \(2026-12-27\)\./);
  assert.match(refusalReason, /Explicitly ask the person in your reply which provider to use/);
  assert.match(refusalReason, /suggest_replies/);
});

test('Ask-each-time local search prompt uses clean provider names and Turn 2 provider selection runs delegated search end-to-end', async t => {
  const service = makeService(t);
  service.credentialSet('brave.apiKey', 'brave-test-key-123456');
  service.webSearchSettingsUpdate({ skipConfirmation: true });

  // 1. Unit-check selectLocalTools + compactLocalSystem across clean and parenthetical follow-ups.
  const fullCatalog = new AgentToolGate(service).list();
  const baseSystem = "You work only on the person's existing fn internet app. ".repeat(80);
  const turn1Hint = {
    scopeKind: 'item',
    section: null,
    itemConnectorId: 'rss',
    userText: 'Are there other articles about the costs in Russia from the war on the web?',
    configuredSearchProviders: ['brave', 'claude', 'codex'],
    defaultSearchProvider: null,
  };
  const turn1Tools = selectLocalTools(fullCatalog, turn1Hint);
  assert.equal(turn1Tools.some(tool => tool.name === 'web_search'), true);
  const turn1System = compactLocalSystem(baseSystem, turn1Tools.map(tool => tool.name), turn1Hint);
  assert.match(turn1System, /Brave, Claude, or Codex/);
  assert.match(turn1System, /"Use Brave", "Use Claude", "Use Codex"/);
  assert.doesNotMatch(turn1System, /claude \(Claude\)|brave \(Brave\)|codex \(Codex\)/);

  for (const followUp of ['Use Claude', 'Use claude (Claude)', 'Go with Brave', 'Yes, use Codex']) {
    const turn2Hint = { ...turn1Hint, userText: followUp, previousUserText: turn1Hint.userText };
    const turn2Tools = selectLocalTools(fullCatalog, turn2Hint);
    assert.equal(turn2Tools.some(tool => tool.name === 'web_search'), true, `web_search must stay offered for "${followUp}"`);
    const turn2System = compactLocalSystem(baseSystem, turn2Tools.map(tool => tool.name), turn2Hint);
    assert.match(turn2System, /WEB SEARCH:/, `WEB SEARCH rule must stay present for "${followUp}"`);
  }

  // 2. Full 2-turn Agent + real LocalModelRuntime flow: Turn 1 asks provider, Turn 2 ("Use claude (Claude)") executes Claude search!
  const seenToolLists = [];
  let claudeQueries = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen3.6-35b-a3b' }] }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const toolNames = (body.tools ?? []).map(entry => entry.function?.name);
    seenToolLists.push(toolNames);
    const lastMsg = body.messages.at(-1);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (lastMsg?.role === 'tool') {
      res.end(JSON.stringify({
        choices: [{
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: 'Here is coverage on the war costs: [War Economic Impact](https://news.synthetic-host.org/russia-war-costs).',
          },
        }],
      }));
      return;
    }
    const promptText = typeof lastMsg?.content === 'string' ? lastMsg.content : '';
    if (/Their question:\s*Use claude/i.test(promptText)) {
      res.end(JSON.stringify({
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{
              id: 'call_claude_search',
              type: 'function',
              function: {
                name: 'web_search',
                arguments: JSON.stringify({ provider: 'claude', query: 'Russia war economic costs' }),
              },
            }],
          },
        }],
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: 'Which search provider would you like me to use: Brave or Claude?',
          tool_calls: [{
            id: 'call_replies',
            type: 'function',
            function: {
              name: 'suggest_replies',
              arguments: JSON.stringify({ replies: ['Use Brave', 'Use Claude'] }),
            },
          }],
        },
      }],
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeHttpServer(server));
  const { port } = server.address();

  await service.localModelConfigUpdate({ baseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'qwen3.6-35b-a3b', searchProvider: null });
  const localRuntime = new LocalModelRuntime({
    source: {
      config: () => service.localModelSettings(),
      apiKey: () => service.localModelApiKeyStatus(),
      generation: () => service.localModelGeneration(),
    },
  });
  const claudeRuntime = {
    id: 'claude-code',
    name: 'Claude',
    status: async () => ({
      id: 'claude-code', name: 'Claude', provider: 'Anthropic', dataUrl: 'https://code.claude.com/docs/en/data-usage',
      ready: true, version: '2.1.100', method: 'subscription', plan: 'max', versionChecked: true, problem: null,
    }),
    search: async request => {
      claudeQueries.push(request.query);
      return {
        results: [{ title: 'War Economic Impact', url: 'https://news.synthetic-host.org/russia-war-costs', snippet: 'Economic costs of the war in Russia.' }],
        cost: 'Uses your Claude subscription.',
      };
    },
    async *turn() { yield { type: 'text', text: 'unused' }; },
  };
  const agent = new Agent(service, { runtimes: [claudeRuntime, localRuntime] });

  const run1 = await agent.begin({ question: 'Are there other articles about the costs in Russia from the war on the web?', runtime: 'local-model' });
  const ev1 = [];
  for await (const e of run1(new AbortController().signal)) ev1.push(e);
  const chatId = ev1.find(e => e.type === 'started').chatId;
  assert.deepEqual(ev1.find(e => e.type === 'replies')?.replies, ['Use Brave', 'Use Claude']);

  const run2 = await agent.begin({ chatId, question: 'Use claude (Claude)', runtime: 'local-model', suggested: true });
  const ev2 = [];
  for await (const e of run2(new AbortController().signal)) ev2.push(e);
  assert.equal(ev2.some(e => e.type === 'error'), false);
  assert.equal(seenToolLists.at(-2)?.includes('web_search'), true, 'Turn 2 must offer web_search to the local model');
  assert.deepEqual(claudeQueries, ['Russia war economic costs']);
  assert.match(ev2.filter(e => e.type === 'text').map(e => e.text).join(''), /War Economic Impact/);
  assert.equal(ev2.find(e => e.type === 'links')?.links?.[0]?.url, 'https://news.synthetic-host.org/russia-war-costs');
});

test('unbound localModel API key cannot be reused on a new server URL, surviving chat bindings never evict, and missing bindings fail closed', async t => {
  const service = makeService(t);
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'sk-old-server-secret-12345' });
  // Simulate damaged-library restore clearing agent.localModel while localModel.apiKey survives in credentials/.
  service.store.settingRemove('agent.localModel');
  assert.equal(service.localModelSettings(), null);
  assert.equal(service.localModelApiKeyStatus().configured, true);

  await assert.rejects(
    () => service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1' }),
    /saved API key from an earlier server/i,
  );
  // Explicitly clearing the key allows configuring the new server.
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1', apiKey: null });
  assert.equal(service.localModelApiKeyStatus().configured, false);

  // Over 200 chats never evict the first surviving chat's endpoint binding, and deleting a chat removes its binding.
  const firstEndpoint = service.localModelSettings().endpointId;
  const firstChat = service.store.chatCreate({ id: 'chat-keep-0', title: 'First', named: false, runtime: 'local-model', now: '2026-10-01T00:00:00.000Z' });
  service.localModelChatEndpointSet(firstChat.id, firstEndpoint);
  for (let i = 1; i <= 210; i += 1) {
    const c = service.store.chatCreate({ id: `chat-keep-${i}`, title: `Chat ${i}`, named: false, runtime: 'local-model', now: '2026-10-01T00:00:00.000Z' });
    service.localModelChatEndpointSet(c.id, firstEndpoint);
  }
  assert.equal(service.localModelChatEndpointGet(firstChat.id), firstEndpoint, 'surviving chat binding must never be evicted');

  // An existing local-model chat with prior messages and no binding fails closed rather than talking to the current server.
  const unboundChat = service.store.chatCreate({ id: 'chat-unbound', title: 'Unbound', named: false, runtime: 'local-model', now: '2026-10-01T00:00:00.000Z' });
  service.store.messageAdd({ id: 'msg-1', chatId: unboundChat.id, role: 'user', text: 'Prior private prompt', scope: null, citations: [], tools: [], runtime: null, model: null, complete: true, readUntrusted: false, error: null, createdAt: '2026-10-01T00:00:00.000Z' });
  const stubRuntime = {
    id: 'local-model', name: 'Local model',
    status: async () => ({ id: 'local-model', name: 'Local model', provider: 'Local', dataUrl: '', ready: true, version: null, method: null, plan: null, versionChecked: true, problem: null }),
    async *turn() { yield { type: 'text', text: 'should not run' }; },
  };
  const agent = new Agent(service, { runtimes: [stubRuntime] });
  await assert.rejects(() => agent.begin({ chatId: unboundChat.id, question: 'Follow up', runtime: 'local-model' }), /different local model server/i);
  agent.deleteChat(firstChat.id);
  assert.equal(service.localModelChatEndpointGet(firstChat.id), null, 'deleting a chat removes its binding');
});

test('local-model testConnection rejects foreign_tool replies and stale mid-probe generation changes', async t => {
  let mode = 'foreign';
  let releaseProbe;
  const probeGate = new Promise(resolve => { releaseProbe = resolve; });
  const baseUrl = await startMockOpenAiServer(t, async (req, res) => {
    if (req.method === 'GET') {
      if (mode === 'stale') await probeGate;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen3.6-35b-a3b' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: '{}' } }] } }] }));
  });
  const service = makeService(t);
  await service.localModelConfigUpdate({ baseUrl, defaultModel: 'qwen3.6-35b-a3b' });
  const runtime = new LocalModelRuntime({
    source: { config: () => service.localModelSettings(), apiKey: () => service.localModelApiKeyStatus(), generation: () => service.localModelGeneration() },
  });
  const agent = new Agent(service, { runtimes: [runtime] });

  const foreign = await agent.testLocalModel();
  assert.equal(foreign.ok, false);
  assert.match(foreign.message, /unrecognized tool/i);

  mode = 'stale';
  const pending = agent.testLocalModel();
  await new Promise(resolve => setTimeout(resolve, 25));
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'other' });
  releaseProbe();
  const stale = await pending;
  assert.equal(stale.ok, false);
  assert.match(stale.message, /changed while testing/i);

  // Changing ONLY defaultModel mid-test (same baseUrl/apiKey, generation unchanged) must also invalidate the test result.
  let releaseModelProbe;
  const modelProbeGate = new Promise(resolve => { releaseModelProbe = resolve; });
  const baseUrl2 = await startMockOpenAiServer(t, async (req, res) => {
    if (req.method === 'GET') {
      await modelProbeGate;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }));
  });
  await service.localModelConfigUpdate({ baseUrl: baseUrl2, defaultModel: 'model-a' });
  const genBefore = service.localModelGeneration();
  const pendingModel = agent.testLocalModel();
  await new Promise(resolve => setTimeout(resolve, 25));
  await service.localModelConfigUpdate({ baseUrl: baseUrl2, defaultModel: 'model-b' });
  assert.equal(service.localModelGeneration(), genBefore, 'model-only change does not bump endpoint generation');
  releaseModelProbe();
  const staleModel = await pendingModel;
  assert.equal(staleModel.ok, false);
  assert.match(staleModel.message, /changed while testing/i);
});

test('failed endpoint save never leaks replacement bearer key onto previous server, and same-key URL change preserves key', async t => {
  const service = makeService(t);
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'sk-server-a-secret-11111' });
  const originalSettingSet = service.store.settingSet.bind(service.store);
  service.store.settingSet = (key, value) => {
    if (key === 'agent.localModel') throw new Error('Simulated disk full');
    return originalSettingSet(key, value);
  };
  await assert.rejects(
    () => service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'sk-server-b-secret-22222' }),
    /Simulated disk full/,
  );
  service.store.settingSet = originalSettingSet;
  assert.equal(service.localModelSettings().baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(service.localModelApiKeyStatus().value, 'sk-server-a-secret-11111', 'Server A must keep its own key, never Server B’s key');

  // Changing URL while intentionally supplying the same bearer token must keep that token saved on Server B.
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'sk-server-a-secret-11111' });
  assert.equal(service.localModelSettings().baseUrl, 'http://127.0.0.1:1234/v1');
  assert.equal(service.localModelApiKeyStatus().value, 'sk-server-a-secret-11111');

  // Orphaned key with no endpoint configured: failing credential write AND DB rollback must still quarantine the orphaned key.
  service.store.settingRemove('agent.localModel');
  assert.equal(service.localModelApiKeyStatus().unbound, true);
  assert.equal(service.localModelApiKeyStatus().value, undefined);
  assert.throws(() => service.credentialSet('localModel.apiKey', 'sk-unattached-key-999999'), /Configure a local or Tailscale server URL/i);
  const origCredSet = service.credentials.set.bind(service.credentials);
  const origSettingRemove = service.store.settingRemove.bind(service.store);
  service.credentials.set = (id, val) => {
    if (id === 'localModel.apiKey') throw new Error('Simulated keychain write failure');
    return origCredSet(id, val);
  };
  service.store.settingRemove = key => {
    if (key === 'agent.localModel') throw new Error('Simulated rollback failure');
    return origSettingRemove(key);
  };
  await assert.rejects(
    () => service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:8080/v1', apiKey: 'sk-server-c-secret-33333' }),
    /Simulated keychain write failure/,
  );
  service.credentials.set = origCredSet;
  service.store.settingRemove = origSettingRemove;
  // Orphaned key was removed before settingSet, and keyBoundEndpointId is null so no secret can ever leak to Server C.
  assert.equal(service.localModelApiKeyStatus().configured, false);
  assert.equal(service.localModelApiKeyStatus().value, undefined);
  assert.equal(service.localModelSettings().keyBoundEndpointId, null);

  // H-03: Server A + Key A -> save Server B + Key B -> credentials.set persists Key B then throws on status,
  // and restoring Key A also fails -> Server A MUST stay unbound (keyBoundEndpointId: null), never binding Key B!
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'sk-server-a-secret-11111' });
  let credSetCalls = 0;
  service.credentials.set = (id, val) => {
    if (id === 'localModel.apiKey') {
      credSetCalls += 1;
      if (credSetCalls === 1) {
        // Persist Key B, then fail before returning (simulating post-write status/return failure).
        origCredSet(id, val);
        throw new Error('Simulated post-write status failure');
      }
      // Also fail the attempt to restore Key A during rollback.
      throw new Error('Simulated Key A restore failure');
    }
    return origCredSet(id, val);
  };
  const origCredRemove = service.credentials.remove.bind(service.credentials);
  service.credentials.remove = id => {
    if (id === 'localModel.apiKey' && credSetCalls >= 1) throw new Error('Simulated remove failure');
    return origCredRemove(id);
  };
  await assert.rejects(
    () => service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'sk-server-b-secret-22222' }),
    /Simulated post-write status failure/,
  );
  service.credentials.set = origCredSet;
  service.credentials.remove = origCredRemove;
  assert.equal(service.localModelSettings().baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(service.localModelSettings().keyBoundEndpointId, null, 'Server A must remain unbound when Key A cannot be verified');
  assert.equal(service.localModelApiKeyStatus().unbound, true);
  assert.equal(service.localModelApiKeyStatus().value, undefined, 'Server B key must NEVER be returned for Server A');
});

test('an automation that has never belonged to a local model server takes the current one on its first run, and says nothing changed', async t => {
  const service = makeService(t);
  const stubLocal = {
    id: 'local-model', name: 'Local model',
    status: async () => ({ id: 'local-model', name: 'Local model', provider: 'Local', dataUrl: '', ready: true, version: null, method: null, plan: null, versionChecked: true, problem: null }),
    async *turn() { yield { type: 'text', text: 'ok' }; },
  };
  const agent = new Agent(service, { runtimes: [stubLocal] });
  const draft = { instruction: 'Summarize today.', target: 'chat', enabled: false, hours: [7], days: [1] };
  // Made before there was a server, which is also how an older version left one that hadn't run yet.
  const made = [null, 'local-model'].map(runtime => agent.createAutomation({ ...draft, name: `Brief ${runtime}`, runtime }));
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:11434/v1' });
  const { endpointId } = service.localModelSettings();
  for (const { id, name } of made) {
    assert.equal(service.localModelAutomationEndpointGet(id), null, name);
    assert.equal(agent.readAutomation(id).automation.localModelEndpointMismatch, undefined, name);
    assert.equal(agent.updateAutomation(id, { enabled: true }).enabled, true, name);
    await (await agent.startAutomation(id, new AbortController().signal)).finished;
    assert.equal(service.localModelAutomationEndpointGet(id), endpointId, `${name} belongs to the server it ran on`);
  }
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1' });
  for (const { id, name } of made) {
    assert.equal(agent.readAutomation(id).automation.localModelEndpointMismatch, true, name);
    await assert.rejects(() => agent.startAutomation(id, new AbortController().signal), /local model server changed/i);
  }
});

test('local-model automations stay bound across ordinary edits and Automatic renames, and require explicit endpoint confirmation across servers', async t => {
  const service = makeService(t);
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:11434/v1' });
  const serverA = service.localModelSettings().endpointId;
  const stubLocal = {
    id: 'local-model', name: 'Local model',
    status: async () => ({ id: 'local-model', name: 'Local model', provider: 'Local', dataUrl: '', ready: true, version: null, method: null, plan: null, versionChecked: true, problem: null }),
    async *turn() { yield { type: 'text', text: 'ok' }; },
  };
  const stubClaude = {
    id: 'claude-code', name: 'Claude Code',
    status: async () => ({ id: 'claude-code', name: 'Claude Code', provider: 'Anthropic', dataUrl: '', ready: true, version: null, method: 'api-key', plan: null, versionChecked: true, problem: null }),
    async *turn() { yield { type: 'text', text: 'ok' }; },
  };
  const agent = new Agent(service, { runtimes: [stubLocal, stubClaude] });

  const auto = agent.createAutomation({
    name: 'Morning brief',
    instruction: 'Summarize today.',
    runtime: null,
    target: 'chat',
    enabled: false,
    hours: [7],
    days: [1],
  });
  assert.equal(service.localModelAutomationEndpointGet(auto.id), serverA, 'newly created Automatic automation binds to current server');
  // Renaming an Automatic-runtime automation must preserve its Server A binding.
  agent.updateAutomation(auto.id, { name: 'Daily brief' });
  assert.equal(service.localModelAutomationEndpointGet(auto.id), serverA, 'renaming Automatic automation must keep binding');

  // Switch configured local model server to Server B.
  await service.localModelConfigUpdate({ baseUrl: 'http://127.0.0.1:1234/v1' });
  const serverB = service.localModelSettings().endpointId;
  assert.notEqual(serverB, serverA);

  // Enabling alone OR with unchanged { model: null } must be refused and preserve Server A binding.
  assert.throws(() => agent.updateAutomation(auto.id, { enabled: true }), /local model server changed/i);
  assert.throws(() => agent.updateAutomation(auto.id, { enabled: true, model: null }), /local model server changed/i);
  assert.equal(service.localModelAutomationEndpointGet(auto.id), serverA);

  // Wrong endpoint confirmation is rejected.
  assert.throws(() => agent.updateAutomation(auto.id, { confirmLocalModelEndpoint: serverA, enabled: true }), /local model server changed/i);

  // Explicit confirmLocalModelEndpoint for Server B rebinds and enables it.
  const rebound = agent.updateAutomation(auto.id, { confirmLocalModelEndpoint: serverB, enabled: true });
  assert.equal(rebound.localModelEndpointMismatch, undefined);
  assert.equal(service.localModelAutomationEndpointGet(auto.id), serverB);

  // Bound to another server, it's refused on a run too, until the current one is confirmed.
  service.localModelAutomationEndpointSet(auto.id, serverA);
  const moved = agent.readAutomation(auto.id).automation;
  assert.deepEqual([moved.localModelEndpointMismatch, moved.localModelEndpointId], [true, serverB]);
  await assert.rejects(() => agent.startAutomation(auto.id, new AbortController().signal), /local model server changed/i);
  agent.updateAutomation(auto.id, { confirmLocalModelEndpoint: serverB });
  assert.equal(service.localModelAutomationEndpointGet(auto.id), serverB);

  // Explicitly switching to another named runtime clears the local-model binding.
  agent.updateAutomation(auto.id, { runtime: 'claude-code' });
  assert.equal(service.localModelAutomationEndpointGet(auto.id), null);
});
