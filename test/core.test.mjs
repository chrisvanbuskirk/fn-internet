import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InternetService, canonicalUrl } from '../dist/core/service.js';
import { createService } from '../dist/index.js';

const item = (id, overrides = {}) => ({ externalId: id, url: `https://example.com/${id}`,
  title: `Article ${id}`, kind: 'article', publishedAt: '2026-11-01T12:00:00.000Z', ...overrides });

function fixture(t, sync) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-core-'));
  const connector = { id: 'fixture', name: 'Fixture', description: 'Test data only',
    configSchema: z.object({ url: z.url() }).strict(), sync };
  const service = new InternetService(dir, [connector]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (name = 'Example', weight = 1) => service.sourceAdd({ connectorId: 'fixture', name,
    config: { url: `https://example.com/${encodeURIComponent(name)}/feed` }, weight });
  return { service, dir, connector, add };
}

test('repeated sync updates content and preserves read/saved state across process connections', async t => {
  let batch = { items: [item('one')], cursor: { etag: 'first' } };
  const { service, dir, connector, add } = fixture(t, async () => batch);
  const source = add();
  assert.equal((await service.sync(source.id))[0].inserted, 1);
  const first = service.itemList().items[0];
  service.itemUpdate(first.id, { read: true, saved: true });
  batch = { items: [item('one', { title: 'Corrected article' })], cursor: { etag: 'second' } };
  assert.equal((await service.sync(source.id))[0].inserted, 0);
  const reader = new InternetService(dir, [connector]);
  try {
    const updated = reader.itemList().items[0];
    assert.equal(updated.id, first.id);
    assert.equal(updated.title, 'Corrected article');
    assert.equal(updated.read, true);
    assert.equal(updated.saved, true);
    assert.deepEqual(reader.sourceList().items[0].cursor, { etag: 'second' });
  } finally { reader.close(); }
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'fn-internet.sqlite')).mode & 0o777, 0o600);
});

test('invalid batches and network failures preserve data and cursor, then recover', async t => {
  let mode = 'good';
  const { service, add } = fixture(t, async () => {
    if (mode === 'network') throw new Error('Publisher unavailable');
    return { items: mode === 'bad' ? [item('two'), item('bad', { url: 'javascript:alert(1)' })] : [item('one')],
      cursor: { value: mode } };
  });
  const source = add();
  await service.sync();
  for (mode of ['bad', 'network']) {
    assert.equal((await service.sync())[0].status, 'error');
    assert.equal(service.itemList().total, 1);
    assert.deepEqual(service.sourceList().items[0].cursor, { value: 'good' });
    assert.ok(service.sourceList().items[0].lastError);
  }
  mode = 'good';
  assert.equal((await service.sync())[0].status, 'ok');
  assert.equal(service.sourceList().items[0].lastError, null);
  service.sourceUpdate(source.id, { enabled: false });
  assert.deepEqual(await service.sync(), []);
  assert.equal((await service.sync(source.id))[0].status, 'skipped');
});

test('simultaneous CLI/MCP syncs lease a source to one worker', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { service, dir, connector, add } = fixture(t, async () => { await pending; return { items: [item('one')] }; });
  const source = add();
  const second = new InternetService(dir, [connector]);
  try {
    const firstRun = service.sync(source.id);
    assert.equal((await second.sync(source.id))[0].status, 'skipped');
    finish();
    assert.equal((await firstRun)[0].inserted, 1);
    assert.equal((await second.sync(source.id))[0].inserted, 0);
  } finally { finish(); second.close(); }
});

test('editions honor source preferences and caps, hide read/disabled items, deduplicate tracking URLs', async t => {
  const { service, add } = fixture(t, async source => ({ items: source.name === 'Preferred'
    ? [item('one', { url: 'https://example.com/shared?utm_source=preferred' }), item('two'), item('three')]
    : [item('shared', { url: 'https://example.com/shared' }), item('four')] }));
  const preferred = add('Preferred', 5);
  const other = add('Other', 1);
  await service.sync();
  const edition = service.edition({ limit: 10, perSource: 2 });
  assert.equal(edition.items.filter(x => x.sourceId === preferred.id).length, 2);
  assert.equal(new Set(edition.items.map(x => canonicalUrl(x.url))).size, edition.items.length);
  assert.equal(edition.items[0].sourceId, preferred.id);
  assert.ok(edition.items.every(x => x.reasons.length && Number.isFinite(x.score)));
  service.sourceUpdate(other.id, { enabled: false });
  const first = edition.items[0];
  service.itemUpdate(first.id, { read: true });
  assert.ok(service.edition().items.every(x => x.sourceId === preferred.id && x.id !== first.id));
  assert.equal(service.itemList().total, 5, 'all-source archive retains hidden items');
});

test('queries paginate and treat wildcard characters literally', async t => {
  const { service, add } = fixture(t, async () => ({ items: [item('one', { title: '100% worth reading' }), item('two')] }));
  add();
  await service.sync();
  const page = service.itemList({ limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.nextOffset, 1);
  assert.equal(service.itemList({ limit: 1, offset: 1 }).nextOffset, null);
  assert.equal(service.itemList({ query: '%' }).total, 1);
  service.itemUpdate(page.items[0].id, { saved: true });
  assert.equal(service.itemList({ saved: true, unread: true }).total, 1);
});

test('connector contract rejects unknown types, bad configurations and invalid updates', t => {
  const { service, add } = fixture(t, async () => ({ items: [] }));
  const source = add();
  assert.equal(add().id, source.id, 'same connector/config does not duplicate source');
  assert.throws(() => add('Invalid', 11));
  assert.throws(() => service.sourceAdd({ connectorId: 'missing', name: 'No', config: {} }), /Unknown connector/);
  assert.throws(() => service.sourceAdd({ connectorId: 'fixture', name: 'No', config: { url: 'bad' } }));
  assert.throws(() => service.sourceUpdate(source.id, {}));
  assert.throws(() => service.sourceUpdate(source.id, { enabled: 'false' }));
  assert.throws(() => service.itemList({ limit: 0 }));
  assert.throws(() => service.edition({ perSource: 0 }));
  assert.equal(service.connectorList()[0].configSchema.type, 'object');
});

test('a multi-source refresh reloads cursors changed by another process while awaiting', async t => {
  let finish;
  let blockedId;
  const pending = new Promise(resolve => { finish = resolve; });
  const { service, dir, connector, add } = fixture(t, async source => {
    if (source.id === blockedId) await pending;
    return { items: [], cursor: { page: (source.cursor?.page ?? 0) + 1 } };
  });
  add('First');
  add('Later');
  const [early, later] = service.sourceList().items;
  blockedId = early.id;
  const second = new InternetService(dir, [connector]);
  try {
    const all = service.sync();
    await second.sync(later.id);
    finish();
    await all;
    assert.equal(service.sourceList().items.find(x => x.id === later.id).cursor.page, 2);
  } finally { finish(); second.close(); }
});

test('read links do not reappear in an edition through a different source', async t => {
  const { service, add } = fixture(t, async source => ({ items: [item(source.id, {
    url: `https://example.com/shared?utm_source=${source.name}`,
  })] }));
  add('One'); add('Two');
  await service.sync();
  const first = service.edition().items[0];
  service.itemUpdate(first.id, { read: true });
  assert.equal(service.edition().items.length, 0);
  assert.equal(service.itemList().total, 2);
});

test('provider datetime offsets normalize before chronological storage queries', async t => {
  const { service, add } = fixture(t, async () => ({ items: [
    item('earlier', { publishedAt: '2026-11-01T10:00:00+02:00' }),
    item('later', { publishedAt: '2026-11-01T09:00:00Z' }),
  ] }));
  add(); await service.sync();
  const rows = service.itemList().items;
  assert.equal(rows[0].externalId, 'later');
  assert.equal(rows[1].publishedAt, '2026-11-01T08:00:00.000Z');
});

test('the directory lists valid entries, marks what is followed, and serves only its own artwork', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'li-catalog-'));
  const fetched = [];
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const connector = id => ({ id, name: id, description: id, configSchema: z.record(z.string(), z.string()), sync: async () => ({ items: [] }) });
  const service = new InternetService(dir, ['rss', 'podcast', 'youtube'].map(connector), {}, async url => { fetched.push(url); return { body: png, contentType: 'image/png' }; });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const { sections } = service.catalog();
  const items = sections.flatMap(section => section.items);
  assert.ok(items.length > 30);
  assert.equal(new Set(items.map(item => item.id)).size, items.length, 'ids are unique');
  assert.ok(items.every(item => item.added === false));
  assert.ok(items.every(item => !('iconUrl' in item)), 'clients never receive a fetchable address');
  assert.equal(service.sourceList().total, 0, 'listing the directory adds nothing');
  const first = items[0];
  service.sourceAdd({ connectorId: first.connectorId, name: first.name, config: first.config });
  assert.equal(service.catalog().sections.flatMap(section => section.items).find(item => item.id === first.id).added, true);
  assert.equal(await service.catalogIcon('not-in-the-directory'), null);
  assert.equal(fetched.length, 0);
  const withIcon = items.find(item => item.hasIcon);
  assert.deepEqual((await service.catalogIcon(withIcon.id)).body, png);
  assert.equal(fetched.length, 1);
  assert.ok(fetched[0].startsWith('https://'));
});

test('every directory entry fits its real connector schema', () => {
  const dir = mkdtempSync(join(tmpdir(), 'li-catalog-real-'));
  const service = createService(dir);
  try {
    const items = service.catalog().sections.flatMap(section => section.items);
    assert.ok(items.some(item => item.connectorId === 'rss') && items.some(item => item.connectorId === 'podcast') && items.some(item => item.connectorId === 'youtube'));
    for (const item of items) assert.ok(service.sourceAdd({ connectorId: item.connectorId, name: item.name, config: item.config }).id, item.id);
    assert.ok(service.catalog().sections.flatMap(section => section.items).every(item => item.added), 'schema normalization still matches');
  } finally { service.close(); rmSync(dir, { recursive: true, force: true }); }
});
