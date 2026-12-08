import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod/v4';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { InternetService } from '../dist/core/service.js';
import { PROGRAM_HIDDEN_CONNECTORS, TOOLS } from '../dist/core/tools.js';

function library(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-save-url-'));
  const feeds = {};
  const rss = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => ({ items: feeds[source.name] ?? [] }) };
  const service = new InternetService(dir, [rss]);
  t.after(() => { try { service.close(); } catch {} rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { service, feeds };
}

test('itemSaveUrl saves a public web page to Saved with extracted text without adding a source', async t => {
  const { service } = library(t);
  const start = service.changes().cursor;
  service.pageFetcher = async url => ({
    url,
    contentType: 'text/html',
    body: `<title>Harbor Essay</title><article><p>${'A long essay about winter tides and coastal lighthouses. '.repeat(8)}</p></article>`,
  });

  const saved = await service.itemSaveUrl({ url: 'example.com/essay?utm_source=share#top' });
  assert.equal(saved.existing, false);
  assert.equal(saved.fetched, true);
  assert.equal(saved.item.saved, true);
  assert.equal(saved.item.title, 'Harbor Essay');
  assert.equal(saved.item.connectorId, 'saved-page');
  assert.equal(saved.item.sourceName, 'Saved links');
  assert.equal(saved.item.hasText, true);

  // Never creates a visible source, never enters Today, and stays hidden from external MCP programs.
  assert.equal(service.sourceList().total, 0);
  assert.equal(service.status().sourceCount, 0);
  assert.equal(service.status().saved, 1);
  assert.equal(service.edition().items.length, 0);
  assert.equal(service.itemList({ saved: true }).total, 1);
  assert.equal(service.itemList({ query: 'lighthouses' }).total, 1);

  const text = service.itemText(saved.item.id);
  assert.equal(text.origin, 'saved');
  assert.equal(text.whole, true);
  assert.match(text.text, /winter tides/);

  // Appears in /changes for phones, without emitting a fake source.
  const delta = service.changes({ since: start });
  assert.deepEqual(delta.sources, []);
  assert.deepEqual(delta.items.map(item => item.id), [saved.item.id]);

  // MCP items_list hides saved-page via PROGRAM_HIDDEN_CONNECTORS.
  assert.ok(PROGRAM_HIDDEN_CONNECTORS.includes('saved-page'));
  const mcpItems = TOOLS.find(entry => entry.name === 'items_list');
  const fromProgram = await mcpItems.run({ service, hidden: PROGRAM_HIDDEN_CONNECTORS }, { saved: true });
  assert.equal(fromProgram.items.length, 0);
});

test('itemSaveUrl deduplicates existing library items, falls back on fetch failure, and refuses private addresses', async t => {
  const { service, feeds } = library(t);
  service.sourceAdd({ connectorId: 'rss', name: 'Blog', config: {} });
  feeds.Blog = [{ externalId: '1', url: 'https://blog.example.org/post', title: 'Feed Post', summary: 'From feed', kind: 'article', publishedAt: '2026-12-06T10:00:00.000Z' }];
  await service.sync();

  let fetchCalls = 0;
  service.pageFetcher = async () => { fetchCalls += 1; throw new Error('blocked'); };

  // Existing library item is marked saved without fetching or duplicating.
  const existing = await service.itemSaveUrl({ url: 'https://blog.example.org/post?utm_campaign=x' });
  assert.equal(existing.existing, true);
  assert.equal(existing.item.saved, true);
  assert.equal(existing.item.title, 'Feed Post');
  assert.equal(fetchCalls, 0);
  assert.equal(service.itemList({ saved: true }).total, 1);

  // A public URL whose fetch fails still saves the link with the supplied fallback title.
  const fallback = await service.itemSaveUrl({ url: 'https://blocked.example.org/story', title: 'Blocked Story' });
  assert.equal(fallback.existing, false);
  assert.equal(fallback.fetched, false);
  assert.equal(fallback.item.saved, true);
  assert.equal(fallback.item.title, 'Blocked Story');
  assert.equal(service.itemText(fallback.item.id), null);

  // Private/local/non-web addresses are rejected before any fetch.
  for (const bad of ['http://127.0.0.1:4317/api/v1/status', 'http://localhost/admin', 'file:///etc/passwd', 'http://100.64.0.1/']) {
    await assert.rejects(() => service.itemSaveUrl({ url: bad }));
  }
});

test('POST /api/v1/items/save-url enforces mutation header, idempotency, and advertises capability', async t => {
  const { service } = library(t);
  let fetches = 0;
  service.pageFetcher = async url => {
    fetches += 1;
    return { url, contentType: 'text/html', body: '<title>HTTP Saved</title><main><p>Saved through API.</p></main>' };
  };
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  assert.equal((await fetch(`${base}/items/save-url`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.org/p' }) })).status, 403);

  const headers = { 'content-type': 'application/json', 'x-fn-internet': '1', 'idempotency-key': 'save-url-1' };
  const first = await fetch(`${base}/items/save-url`, { method: 'POST', headers, body: JSON.stringify({ url: 'https://example.org/p' }) });
  assert.equal(first.status, 200);
  const body = await first.json();
  assert.equal(body.item.title, 'HTTP Saved');
  assert.equal(body.fetched, true);

  const replay = await fetch(`${base}/items/save-url`, { method: 'POST', headers, body: JSON.stringify({ url: 'https://example.org/p' }) });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal(fetches, 1);

  const info = await (await fetch(`${base}/server`)).json();
  assert.ok(info.capabilities.includes('items.save-url'));
});
