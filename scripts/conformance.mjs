#!/usr/bin/env node
// Conformance CLI for fn internet native clients (HTTP /api/v1) and external MCP agents (fn-internet-mcp).
//
// HTTP client mode runs a synthetic fn internet server behind a validating conformance proxy:
//   npm run conformance -- --serve                      start on http://127.0.0.1:4398 (injects unknown fields)
//   npm run conformance -- --serve --port 4398 --simulate-410 --simulate-401
//   curl http://127.0.0.1:4398/_conformance/report      read live JSON scorecard
//
// MCP agent mode verifies the fn-internet-mcp tool catalog, schemas, safety boundaries, and error handling:
//   npm run conformance -- --mcp
//   npm run conformance -- --mcp --json
import http from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { validate } from './check-api.mjs';
import { diffCompatibility, extractSurface } from './check-compatibility.mjs';

const SPEC_PATH = fileURLToPath(new URL('../server-assets/openapi.json', import.meta.url));
const BASELINE_PATH = fileURLToPath(new URL('../test/fixtures/contract-v1-baseline.json', import.meta.url));

const FORBIDDEN_MCP_PATTERNS = [
  /credential/i,
  /device/i,
  /shell/i,
  /exec/i,
  /backup/i,
  /password/i,
  /token/i,
  /oauth/i,
];

/** Compiles OpenAPI `/api/v1` path templates into matchers sorted from most specific to most general. */
export function compileRouteMatchers(spec) {
  const entries = [];
  for (const [template, pathItem] of Object.entries(spec.paths ?? {})) {
    const segments = template.split('/').filter(Boolean);
    const literalCount = segments.filter(seg => !(seg.startsWith('{') && seg.endsWith('}'))).length;
    const regex = new RegExp(`^/${segments.map(seg => (seg.startsWith('{') && seg.endsWith('}') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`);
    entries.push({ template, pathItem, regex, literalCount, segmentCount: segments.length });
  }
  entries.sort((a, b) => b.literalCount - a.literalCount || b.segmentCount - a.segmentCount);
  return entries;
}

export function matchRoute(matchers, pathname) {
  const clean = pathname.replace(/^\/api\/v1/, '') || '/';
  for (const entry of matchers) {
    if (entry.regex.test(clean)) return { template: entry.template, pathItem: entry.pathItem };
  }
  return null;
}

function injectExtraFields(value) {
  if (Array.isArray(value)) return value.map(item => (item && typeof item === 'object' && !Array.isArray(item) ? { ...item, _conformanceExtra: 'ignore-me' } : item));
  if (!value || typeof value !== 'object') return value;
  const copy = { ...value, _conformanceExtra: { note: 'v1 clients must ignore unknown fields' } };
  if (Array.isArray(copy.items)) {
    copy.items = copy.items.map(entry => (entry && typeof entry === 'object' && !Array.isArray(entry) ? { ...entry, _conformanceExtra: 'ignore-me' } : entry));
  }
  return copy;
}

function readStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

/**
 * Creates a conformance proxy server in front of an upstream fn internet server.
 * Validates incoming client requests against OpenAPI, optionally injects additive unknown fields,
 * optionally simulates 410 cursor resets or 401 expired tokens, and serves GET /_conformance/report.
 */
export function createConformanceProxy({ upstreamPort, spec, injectExtra = true, simulate410 = false, simulate401 = false }) {
  const matchers = compileRouteMatchers(spec);
  let simulated410Used = false;
  let simulated401Used = false;

  const state = {
    startedAt: new Date().toISOString(),
    options: { injectExtra, simulate410, simulate401 },
    requestCount: 0,
    firstApiRoute: null,
    checks: {
      serverDiscoveredFirst: false,
      usedChangesSync: false,
      usedIdempotencyKey: false,
      sentMutationTimestamp: false,
      usedPrivateMediaProxy: false,
      toleratedExtraFields: false,
      recoveredFrom410: !simulate410,
      recoveredFrom401: !simulate401,
    },
    seenRoutes: [],
    violations: [],
    warnings: [],
  };

  let sawInjectedResponse = false;

  const recordViolation = (method, path, message) => {
    state.violations.push({ method, path, message });
  };
  const recordWarning = (method, path, message) => {
    state.warnings.push({ method, path, message });
  };

  const report = () => ({
    ok: state.violations.length === 0,
    ...state,
    seenRoutes: [...new Set(state.seenRoutes)].sort(),
  });

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET' && parsedUrl.pathname === '/_conformance/report') {
      const body = JSON.stringify(report(), null, 2);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(body);
      return;
    }

    const bodyBuf = await readStream(req);
    const isApi = parsedUrl.pathname.startsWith('/api/v1/');
    const apiPath = isApi ? parsedUrl.pathname.slice('/api/v1'.length) : parsedUrl.pathname;

    if (isApi) {
      state.requestCount += 1;
      if (sawInjectedResponse) state.checks.toleratedExtraFields = true;

      if (!state.firstApiRoute) {
        state.firstApiRoute = `${method} ${apiPath}`;
        state.checks.serverDiscoveredFirst = method === 'GET' && apiPath === '/server';
        if (!state.checks.serverDiscoveredFirst) {
          recordWarning(method, apiPath, 'Client did not call GET /api/v1/server first to inspect contractVersion and capabilities.');
        }
      }

      const matched = matchRoute(matchers, parsedUrl.pathname);
      if (!matched) {
        recordViolation(method, apiPath, 'Path is not listed in server-assets/openapi.json.');
      } else {
        const op = matched.pathItem[method.toLowerCase()];
        if (!op) {
          recordViolation(method, apiPath, `Method ${method} is not documented for ${matched.template} in openapi.json.`);
        } else {
          state.seenRoutes.push(`${method} ${matched.template}`);
          const params = [...(matched.pathItem.parameters ?? []), ...(op.parameters ?? [])];
          const headerNames = params.filter(p => p.in === 'header').map(p => p.name.toLowerCase());
          const queryNames = new Set(params.filter(p => p.in === 'query').map(p => p.name));

          for (const key of parsedUrl.searchParams.keys()) {
            if (!queryNames.has(key)) {
              recordViolation(method, apiPath, `Undocumented query parameter "${key}" (server rejects unknown query params).`);
            }
          }

          const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
          if (isMutation && headerNames.includes('x-fn-internet') && req.headers['x-fn-internet'] !== '1') {
            recordViolation(method, apiPath, 'Missing required X-Fn-Internet: 1 header on mutation.');
          }
          if (isMutation && headerNames.includes('idempotency-key')) {
            const key = req.headers['idempotency-key'];
            if (typeof key === 'string' && key.length >= 1 && key.length <= 255) {
              state.checks.usedIdempotencyKey = true;
            } else {
              recordWarning(method, apiPath, 'Mutation did not include an Idempotency-Key header (recommended so retries never duplicate work).');
            }
          }

          if (bodyBuf.length > 0 && (req.headers['content-type'] ?? '').includes('application/json')) {
            let parsedBody;
            try {
              parsedBody = JSON.parse(bodyBuf.toString('utf8'));
            } catch {
              recordViolation(method, apiPath, 'Request body is not valid JSON.');
            }
            if (parsedBody !== undefined) {
              const reqSchema = op.requestBody?.content?.['application/json']?.schema;
              if (reqSchema) {
                const checked = validate(reqSchema, parsedBody, spec, '$');
                for (const problem of checked.problems) {
                  recordViolation(method, apiPath, `Request body failed OpenAPI schema: ${problem}`);
                }
              }
              if ((matched.template === '/items/{id}' && method === 'PATCH') || (matched.template === '/podcasts/episodes/{id}/playback' && method === 'PATCH')) {
                if (typeof parsedBody?.at === 'string' && !Number.isNaN(Date.parse(parsedBody.at))) {
                  state.checks.sentMutationTimestamp = true;
                } else {
                  recordWarning(method, apiPath, 'Read/saved or playback update omitted ISO-8601 "at" timestamp for offline conflict resolution.');
                }
              }
            }
          }

          if (matched.template === '/changes' && method === 'GET') {
            state.checks.usedChangesSync = true;
            if (simulate410 && !simulated410Used && parsedUrl.searchParams.has('since')) {
              simulated410Used = true;
              res.writeHead(410, { 'content-type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ error: 'Conformance simulated expired cursor; perform a full resync.', code: 'cursor_expired' }));
              return;
            }
            if (simulated410Used && !parsedUrl.searchParams.has('since')) {
              state.checks.recoveredFrom410 = true;
            }
          }

          if (['/items/{id}/image', '/items/{id}/images/{slot}', '/sources/{id}/avatar'].includes(matched.template)) {
            state.checks.usedPrivateMediaProxy = true;
          }

          if (simulate401 && !simulated401Used && req.headers.authorization) {
            simulated401Used = true;
            res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Conformance simulated expired token.', code: 'invalid_token' }));
            return;
          }
          if (simulated401Used && req.headers.authorization && apiPath !== '/server') {
            state.checks.recoveredFrom401 = true;
          }
        }
      }
    }

    // Forward to upstream server
    const headers = { ...req.headers, host: `127.0.0.1:${upstreamPort}` };
    delete headers['content-length'];
    const upstreamReq = http.request({
      hostname: '127.0.0.1',
      port: upstreamPort,
      path: rawUrl,
      method,
      headers: { ...headers, ...(bodyBuf.length ? { 'content-length': String(bodyBuf.length) } : {}) },
    }, async upstreamRes => {
      const respBuf = await readStream(upstreamRes);
      const contentType = String(upstreamRes.headers['content-type'] ?? '');
      const status = upstreamRes.statusCode ?? 500;
      const outHeaders = { ...upstreamRes.headers };

      if (injectExtra && isApi && status >= 200 && status < 300 && contentType.includes('application/json') && apiPath !== '/openapi.json') {
        try {
          const parsed = JSON.parse(respBuf.toString('utf8'));
          const augmented = Buffer.from(JSON.stringify(injectExtraFields(parsed)), 'utf8');
          delete outHeaders['content-length'];
          outHeaders['content-length'] = String(augmented.length);
          sawInjectedResponse = true;
          res.writeHead(status, outHeaders);
          res.end(augmented);
          return;
        } catch { /* fall through to raw bytes */ }
      }
      res.writeHead(status, outHeaders);
      res.end(respBuf);
    });

    upstreamReq.on('error', error => {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: `Upstream conformance server failed: ${error.message}`, code: 'internal' }));
    });
    if (bodyBuf.length) upstreamReq.write(bodyBuf);
    upstreamReq.end();
  });

  return { server, report };
}

/** Runs an automated end-to-end MCP agent conformance suite against the real MCP server. */
export async function runMcpConformance({ baselinePath = BASELINE_PATH, specPath = SPEC_PATH } = {}) {
  const [{ InternetService }, { Agent }, { createMcpServer }, { CAPABILITIES }, { ERROR_CODES }] = await Promise.all([
    import('../dist/core/service.js'),
    import('../dist/core/agent.js'),
    import('../dist/adapters/mcp.js'),
    import('../dist/adapters/web.js'),
    import('../dist/core/types.js'),
  ]);

  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fn-mcp-conf-')));
  const syntheticConnector = {
    id: 'rss',
    name: 'RSS',
    description: 'Synthetic conformance feed',
    configSchema: z.looseObject({ url: z.string() }),
    sync: async () => ({
      items: [
        {
          externalId: 'conf-1',
          url: 'https://example.org/story-1',
          commentsUrl: 'https://news.ycombinator.com/item?id=424242',
          title: 'Synthetic Conformance Story',
          summary: 'A clean synthetic summary for MCP testing.',
          kind: 'article',
          publishedAt: '2026-12-12T12:00:00.000Z',
        },
      ],
    }),
  };

  const service = new InternetService(dir, [syntheticConnector]);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Synthetic Feed', config: { url: 'https://example.org/rss.xml' } });
  await service.sync(source.id);

  const agent = new Agent(service, { runtimes: [] });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fn-internet-conformance', version: '1.0.0' });
  const checks = [];
  const pass = (name, detail) => checks.push({ name, ok: true, detail });
  const fail = (name, detail) => checks.push({ name, ok: false, detail });

  try {
    await createMcpServer(service, agent).connect(theirs);
    await client.connect(ours);

    // 1. Tool catalog & backwards-compatibility against frozen baseline
    const { tools } = await client.listTools();
    const current = extractSurface({ spec, capabilities: CAPABILITIES, errorCodes: ERROR_CODES, mcpTools: tools });
    const compat = diffCompatibility({ ...baseline, http: {}, capabilities: [], errorCodes: [] }, { ...current, http: {}, capabilities: [], errorCodes: [] });
    if (compat.breaking.length === 0) {
      pass('mcp_baseline_compatibility', `${tools.length} tools match frozen v1 MCP baseline with zero breaking changes.`);
    } else {
      fail('mcp_baseline_compatibility', compat.breaking.join('; '));
    }

    // 2. Safety boundary: no forbidden host/credential/device tools exposed
    const leaks = tools.map(t => t.name).filter(name => FORBIDDEN_MCP_PATTERNS.some(rx => rx.test(name)));
    if (leaks.length === 0) {
      pass('mcp_safety_boundary', 'No credential, device, shell, or OAuth tools are exposed to external MCP agents.');
    } else {
      fail('mcp_safety_boundary', `Unexpected privileged tool names exposed: ${leaks.join(', ')}`);
    }

    // 3. Core read tools return structured JSON payloads
    const sourcesRes = await client.callTool({ name: 'fn_internet_sources_list', arguments: {} });
    const sourcesData = JSON.parse(sourcesRes.content?.[0]?.text ?? '{}');
    if (!sourcesRes.isError && Array.isArray(sourcesData.items) && sourcesData.items.length >= 1) {
      pass('mcp_sources_list', `sources_list returned ${sourcesData.items.length} source(s).`);
    } else {
      fail('mcp_sources_list', `Unexpected sources_list response: ${JSON.stringify(sourcesRes)}`);
    }

    const itemsRes = await client.callTool({ name: 'fn_internet_items_list', arguments: { limit: 5 } });
    const itemsData = JSON.parse(itemsRes.content?.[0]?.text ?? '{}');
    if (!itemsRes.isError && Array.isArray(itemsData.items) && itemsData.items.length === 1) {
      pass('mcp_items_list', 'items_list returned expected synthetic item payload.');
    } else {
      fail('mcp_items_list', `Unexpected items_list response: ${JSON.stringify(itemsRes)}`);
    }

    // 4. Note save + read round-trip
    const savedNote = await client.callTool({ name: 'fn_internet_note_save', arguments: { title: 'Conformance Note', body: 'Verified MCP note round-trip.' } });
    const noteReceipt = JSON.parse(savedNote.content?.[0]?.text ?? '{}');
    const readNote = noteReceipt.id ? await client.callTool({ name: 'fn_internet_note_read', arguments: { id: noteReceipt.id, from: 0 } }) : null;
    const noteBody = readNote ? JSON.parse(readNote.content?.[0]?.text ?? '{}') : null;
    if (!savedNote.isError && !readNote?.isError && noteBody?.body === 'Verified MCP note round-trip.') {
      pass('mcp_note_roundtrip', 'note_save and note_read round-tripped cleanly.');
    } else {
      fail('mcp_note_roundtrip', 'Note save/read round-trip failed.');
    }

    // 5. Structured error handling on nonexistent IDs
    const missing = await client.callTool({ name: 'fn_internet_note_read', arguments: { id: '00000000-0000-4000-8000-000000000000', from: 0 } });
    if (missing.isError === true) {
      pass('mcp_error_handling', 'Invalid note ID returned clean MCP isError=true response.');
    } else {
      fail('mcp_error_handling', `Expected isError=true for missing note, got: ${JSON.stringify(missing)}`);
    }
  } finally {
    await client.close().catch(() => {});
    try { service.close(); } catch { /* closed by MCP server */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return {
    ok: checks.every(c => c.ok),
    checks,
  };
}

async function runServe({ port, injectExtra, simulate410, simulate401 }) {
  const [{ InternetService }, { Agent }, { createWebServer, closeWebServer }] = await Promise.all([
    import('../dist/core/service.js'),
    import('../dist/core/agent.js'),
    import('../dist/adapters/web.js'),
  ]);
  const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fn-http-conf-')));
  const syntheticConnector = {
    id: 'rss',
    name: 'RSS',
    description: 'Synthetic conformance feed',
    configSchema: z.looseObject({ url: z.string() }),
    sync: async () => ({
      items: [
        {
          externalId: 'conf-hn-1',
          url: 'https://example.org/conformance-article',
          commentsUrl: 'https://news.ycombinator.com/item?id=123456',
          title: 'Conformance Article with Comments',
          summary: 'Synthetic article for client conformance testing.',
          kind: 'article',
          publishedAt: '2026-12-12T12:00:00.000Z',
        },
      ],
    }),
  };

  const service = new InternetService(dir, [syntheticConnector]);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Conformance Feed', config: { url: 'https://example.org/rss.xml' } });
  await service.sync(source.id);
  const agent = new Agent(service, { runtimes: [] });
  const upstream = createWebServer(service, { agent: { service: agent, token: 'conformance-agent-token' } });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  const { server: proxy, report } = createConformanceProxy({ upstreamPort, spec, injectExtra, simulate410, simulate401 });
  await new Promise(resolve => proxy.listen(port, '127.0.0.1', resolve));
  const actualPort = proxy.address().port;

  console.log(`fn internet Client Conformance Server running at http://127.0.0.1:${actualPort}`);
  console.log(`  Inject extra JSON fields: ${injectExtra ? 'ON' : 'OFF'}`);
  console.log(`  Simulate 410 cursor reset: ${simulate410 ? 'ON' : 'OFF'}`);
  console.log(`  Simulate 401 token expiry: ${simulate401 ? 'ON' : 'OFF'}`);
  console.log(`  Live report endpoint: http://127.0.0.1:${actualPort}/_conformance/report`);
  console.log('Point your client at this URL, exercise it, then press Ctrl+C for the final report.');

  const shutdown = async () => {
    const summary = report();
    console.log('\n--- Client Conformance Report ---');
    console.log(JSON.stringify(summary, null, 2));
    await new Promise(resolve => proxy.close(resolve));
    await closeWebServer(upstream).catch(() => {});
    try { service.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    process.exit(summary.ok ? 0 : 1);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function main() {
  const { values } = parseArgs({
    options: {
      serve: { type: 'boolean', default: false },
      mcp: { type: 'boolean', default: false },
      port: { type: 'string', default: '4398' },
      'no-inject-extra': { type: 'boolean', default: false },
      'simulate-410': { type: 'boolean', default: false },
      'simulate-401': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  if (!values.serve && !values.mcp) {
    console.log('Usage:');
    console.log('  npm run conformance -- --mcp [--json]');
    console.log('  npm run conformance -- --serve [--port 4398] [--no-inject-extra] [--simulate-410] [--simulate-401]');
    process.exit(0);
  }

  if (values.mcp) {
    const result = await runMcpConformance();
    if (values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const check of result.checks) {
        console.log(`${check.ok ? 'PASS' : 'FAIL'} ${check.name}: ${check.detail}`);
      }
    }
    process.exit(result.ok ? 0 : 1);
  }

  if (values.serve) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error('Port must be an integer between 0 and 65535.');
      process.exit(1);
    }
    await runServe({
      port,
      injectExtra: !values['no-inject-extra'],
      simulate410: values['simulate-410'],
      simulate401: values['simulate-401'],
    });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
