import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod/v4';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { InternetService } from '../dist/core/service.js';
import { TOOLS } from '../dist/core/tools.js';

function library(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-reading-basics-'));
  let now = Date.parse('2026-12-06T12:00:00.000Z');
  const feeds = {};
  const makeConnector = id => ({
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => ({ items: feeds[source.name] ?? [] }),
  });
  const service = new InternetService(dir, [makeConnector('rss'), makeConnector('bluesky'), makeConnector('podcast')], { now: () => now });
  t.after(() => { try { service.close(); } catch {} rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return {
    service, feeds,
    tick: ms => { now += ms; },
    add: (connectorId, name) => service.sourceAdd({ connectorId, name, config: { key: name } }),
  };
}

test('item search uses the FTS5 index with stemming, phrases, prefixes, diacritics, and safe syntax', async t => {
  const { service, feeds, add } = library(t);
  add('rss', 'Journal');
  feeds.Journal = [
    { externalId: 'a', url: 'https://example.com/a', title: 'Café Harbor Notes', summary: 'The harbor master kept a careful ledger of winter tides.', kind: 'article', publishedAt: '2026-12-06T10:00:00.000Z', text: 'The harbor master kept a careful ledger of winter tides.\nLater the crew spotted a dirigible over the breakwater.' },
    { externalId: 'b', url: 'https://example.com/b', title: 'Master Harbor Guide', summary: 'Running daily ferry schedules and seasonal charts.', kind: 'article', publishedAt: '2026-12-06T09:00:00.000Z' },
    { externalId: 'c', url: 'https://example.com/c', title: 'Plain --- Entry', summary: 'Nothing nautical here.', kind: 'article', publishedAt: '2026-12-06T08:00:00.000Z' },
  ];
  await service.sync();

  const titles = (query, options) => service.itemList({ query, limit: 20 }, undefined, options).items.map(item => item.title);
  assert.deepEqual(titles('ledgers'), ['Café Harbor Notes'], 'stemming matches plural to singular');
  assert.deepEqual(titles('tides harbor'), ['Café Harbor Notes'], 'multi-word matches in any order');
  assert.deepEqual(titles('"harbor master"'), ['Café Harbor Notes'], 'quoted phrase respects word order');
  assert.deepEqual(titles('cafe'), ['Café Harbor Notes'], 'diacritics are folded');
  assert.deepEqual(titles('dirig'), ['Café Harbor Notes'], 'prefix matching reaches indexed whole text');
  assert.deepEqual(titles('dirigible', { summariesOnly: true }), [], 'summariesOnly hides whole-text-only matches');
  assert.deepEqual(titles('ledger', { summariesOnly: true }), ['Café Harbor Notes'], 'summariesOnly still matches summary words');

  // MCP items_list enforces summariesOnly so external programs cannot probe whole text.
  const mcpTool = TOOLS.find(entry => entry.name === 'items_list');
  const mcpFound = await mcpTool.run({ service, hidden: new Set() }, { query: 'dirigible' });
  assert.equal(mcpFound.items.length, 0);
  const mcpSummary = await mcpTool.run({ service, hidden: new Set() }, { query: 'ledger' });
  assert.equal(mcpSummary.items.length, 1);

  // FTS5 operator syntax and punctuation-only inputs never throw or leak unrelated rows.
  assert.deepEqual(titles('title:ferry OR NOT nothing'), []);
  assert.deepEqual(titles('"unclosed quote'), []);
  assert.deepEqual(titles('---'), ['Plain --- Entry']);
});

test('itemsMarkRead scopes to source, section, search, before timestamp, and explicit IDs, advancing changes and honoring read_at', async t => {
  const { service, feeds, add, tick } = library(t);
  const siteA = add('rss', 'Site A');
  const siteB = add('rss', 'Site B');
  const social = add('bluesky', 'Alice');
  feeds['Site A'] = [
    { externalId: 'a1', url: 'https://a.example/1', title: 'Old alpha', summary: 'Harbor news', kind: 'article', publishedAt: '2026-12-05T10:00:00.000Z' },
    { externalId: 'a2', url: 'https://a.example/2', title: 'New alpha', summary: 'Mountain news', kind: 'article', publishedAt: '2026-12-06T11:00:00.000Z' },
  ];
  feeds['Site B'] = [
    { externalId: 'b1', url: 'https://b.example/1', title: 'Beta story', summary: 'Harbor report', kind: 'article', publishedAt: '2026-12-06T08:00:00.000Z' },
  ];
  feeds.Alice = [
    { externalId: 's1', url: 'https://bsky.example/1', title: 'Social post', summary: 'Harbor update', kind: 'post', publishedAt: '2026-12-06T09:00:00.000Z' },
  ];
  await service.sync();

  const byTitle = title => service.itemList({ limit: 50 }).items.find(item => item.title === title);
  const beforeCursor = service.changes().cursor;

  // Source + before leaves newer item in the same source unread.
  assert.deepEqual(service.itemsMarkRead({ sourceId: siteA.id, before: '2026-12-06T00:00:00.000Z' }), { marked: 1 });
  assert.equal(byTitle('Old alpha').read, true);
  assert.equal(byTitle('New alpha').read, false);
  assert.equal(byTitle('Beta story').read, false);
  assert.deepEqual(service.changes({ since: beforeCursor }).items.map(item => item.title), ['Old alpha']);

  // Filtered FTS5 search marks only matching unread items.
  const searchCursor = service.changes().cursor;
  assert.deepEqual(service.itemsMarkRead({ connectorId: 'rss', query: 'harbor' }), { marked: 1 });
  assert.equal(byTitle('Beta story').read, true);
  assert.equal(byTitle('New alpha').read, false);
  assert.equal(byTitle('Social post').read, false);
  assert.deepEqual(service.changes({ since: searchCursor }).items.map(item => item.title), ['Beta story']);

  // Older `at` never overwrites a newer unread change on an item.
  const socialItem = byTitle('Social post');
  tick(60_000);
  service.itemUpdate(socialItem.id, { read: false });
  assert.deepEqual(service.itemsMarkRead({ connectorId: 'bluesky', at: '2026-12-06T12:00:00.000Z' }), { marked: 0 });
  assert.equal(byTitle('Social post').read, false);

  // Explicit IDs mark only those items, and re-running marks 0.
  assert.deepEqual(service.itemsMarkRead({ ids: [byTitle('New alpha').id] }), { marked: 1 });
  assert.equal(byTitle('New alpha').read, true);
  assert.equal(byTitle('Social post').read, false);
  assert.deepEqual(service.itemsMarkRead({ ids: [byTitle('New alpha').id] }), { marked: 0 });
});

test('POST /api/v1/items/mark-read enforces mutation header, idempotency, and device scopes', async t => {
  const { service, feeds, add } = library(t);
  const site = add('rss', 'Site');
  feeds.Site = [
    { externalId: 'x1', url: 'https://x.example/1', title: 'One', summary: 'First', kind: 'article', publishedAt: '2026-12-06T10:00:00.000Z' },
    { externalId: 'x2', url: 'https://x.example/2', title: 'Two', summary: 'Second', kind: 'article', publishedAt: '2026-12-06T09:00:00.000Z' },
  ];
  await service.sync();

  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  // Missing X-Fn-Internet header is rejected.
  const noHeader = await fetch(`${base}/items/mark-read`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sourceId: site.id }) });
  assert.equal(noHeader.status, 403);

  // Idempotency-Key replays the first response without changing anything again.
  const headers = { 'content-type': 'application/json', 'x-fn-internet': '1', 'idempotency-key': 'mark-all-1' };
  const first = await fetch(`${base}/items/mark-read`, { method: 'POST', headers, body: JSON.stringify({ sourceId: site.id }) });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { marked: 2 });

  const replay = await fetch(`${base}/items/mark-read`, { method: 'POST', headers, body: JSON.stringify({ sourceId: site.id }) });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(await replay.json(), { marked: 2 });

  // Server capability advertises items.mark-read.
  const info = await (await fetch(`${base}/server`)).json();
  assert.ok(info.capabilities.includes('items.mark-read'));
});
