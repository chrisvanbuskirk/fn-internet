import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { InternetService } from '../dist/core/service.js';
import { createConformanceProxy, runMcpConformance } from '../scripts/conformance.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

const spec = JSON.parse(readFileSync(new URL('../server-assets/openapi.json', import.meta.url), 'utf8'));

test('MCP conformance suite passes end-to-end against the real MCP server', async () => {
  const result = await runMcpConformance();
  assert.equal(result.ok, true, JSON.stringify(result.checks, null, 2));
  assert.ok(result.checks.length >= 6);
});

test('HTTP conformance proxy verifies compliant clients and flags non-compliant requests', async t => {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-conf-test-'))));
  const connector = {
    id: 'rss', name: 'RSS', description: 'Synthetic', configSchema: z.looseObject({ url: z.string() }),
    sync: async () => ({
      items: [{ externalId: 'c-1', url: 'https://example.org/1', commentsUrl: 'https://news.ycombinator.com/item?id=1', title: 'Story 1', kind: 'article' }],
    }),
  };
  const service = new InternetService(dir, [connector]);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: { url: 'https://example.org/rss.xml' } });
  await service.sync(source.id);
  const item = service.itemList({ sourceId: source.id, limit: 1 }).items[0];
  const upstream = createWebServer(service);
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const { server: proxy } = createConformanceProxy({ upstreamPort: upstream.address().port, spec, injectExtra: true, simulate410: true });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));

  t.after(async () => {
    await new Promise(resolve => proxy.close(resolve));
    await closeWebServer(upstream).catch(() => {});
    try { service.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const base = `http://127.0.0.1:${proxy.address().port}`;

  // 1. Compliant sequence: discover /server first, observe injected extra field, sync /changes (recover from 410), mutate with headers + at.
  const srv = await (await fetch(`${base}/api/v1/server`)).json();
  assert.ok(srv._conformanceExtra, 'conformance proxy injects unknown additive fields into JSON responses');
  assert.ok(srv.capabilities.includes('items.comments'));

  const initialChanges = await (await fetch(`${base}/api/v1/changes`)).json();
  const expired = await fetch(`${base}/api/v1/changes?since=${encodeURIComponent(initialChanges.cursor)}`);
  assert.equal(expired.status, 410);
  const resynced = await fetch(`${base}/api/v1/changes`);
  assert.equal(resynced.status, 200);

  const patch = await fetch(`${base}/api/v1/items/${encodeURIComponent(item.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-fn-internet': '1', 'idempotency-key': 'conf-key-1' },
    body: JSON.stringify({ read: true, at: '2026-12-12T18:00:00.000Z' }),
  });
  assert.equal(patch.status, 200);

  const goodReport = await (await fetch(`${base}/_conformance/report`)).json();
  assert.equal(goodReport.ok, true, JSON.stringify(goodReport.violations));
  assert.equal(goodReport.checks.serverDiscoveredFirst, true);
  assert.equal(goodReport.checks.usedChangesSync, true);
  assert.equal(goodReport.checks.usedIdempotencyKey, true);
  assert.equal(goodReport.checks.sentMutationTimestamp, true);
  assert.equal(goodReport.checks.toleratedExtraFields, true);
  assert.equal(goodReport.checks.recoveredFrom410, true);

  // 2. Non-compliant requests must be flagged as violations.
  await fetch(`${base}/api/v1/items?bogusParam=1`);
  await fetch(`${base}/api/v1/items/${encodeURIComponent(item.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ read: 'not-a-boolean' }),
  });
  const badReport = await (await fetch(`${base}/_conformance/report`)).json();
  assert.equal(badReport.ok, false);
  assert.ok(badReport.violations.some(v => v.message.includes('Undocumented query parameter "bogusParam"')));
  assert.ok(badReport.violations.some(v => v.message.includes('Missing required X-Fn-Internet: 1')));
  assert.ok(badReport.violations.some(v => v.message.includes('Request body failed OpenAPI schema')));
});
