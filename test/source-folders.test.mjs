import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { createAgent, createService } from '../dist/index.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const SITE_A = 'https://alpha.testsite.org/feed.xml';
const SITE_B = 'https://beta.testsite.org/feed.xml';
const SITE_C = 'https://gamma.testsite.org/feed.xml';
const ATOM = (title) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${title}</title><entry><id>1</id><title>Post</title><link href="https://alpha.testsite.org/1"/></entry></feed>`;

async function fixture(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-folders-'))));
  const service = createService(dir);
  service.feedFetcher = async url => {
    if (url === SITE_A) return { status: 200, url, body: ATOM('Alpha') };
    if (url === SITE_B) return { status: 200, url, body: ATOM('Beta') };
    if (url === SITE_C) return { status: 200, url, body: ATOM('Gamma') };
    return { status: 404, url, body: '' };
  };
  const token = 'folders-local-token';
  const server = createWebServer(service, { agent: { token, service: createAgent(service).agent } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await closeWebServer(server);
    try { service.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const req = async (method, path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json', 'X-Fn-Internet': '1' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, json: await response.json().catch(() => null) };
  };
  return { dir, service, token, req };
}

test('source folders can be set, updated, cleared, and synced through /changes', async t => {
  const { req } = await fixture(t);

  const info = await req('GET', '/server');
  assert.equal(info.status, 200);
  assert.ok(info.json.capabilities.includes('sources.folders'));

  // Create a source with a folder (normalized whitespace)
  const created = await req('POST', '/sources', {
    connectorId: 'rss',
    name: 'Alpha Blog',
    config: { url: SITE_A },
    folder: '  Tech   News  ',
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.folder, 'Tech News');
  const id = created.json.id;

  // Record changes cursor before modifying folder
  const c0 = (await req('GET', '/changes')).json.cursor;

  // Updating another field keeps folder intact
  const renamed = await req('PATCH', `/sources/${id}`, { name: 'Alpha Daily' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.name, 'Alpha Daily');
  assert.equal(renamed.json.folder, 'Tech News');
  const c1 = (await req('GET', '/changes')).json.cursor;

  // Setting the same folder does not advance changes cursor
  const same = await req('PATCH', `/sources/${id}`, { folder: 'Tech News' });
  assert.equal(same.status, 200);
  assert.equal((await req('GET', `/changes?since=${encodeURIComponent(c1)}`)).json.sources.length, 0);

  // Changing folder advances /changes with the new folder
  const moved = await req('PATCH', `/sources/${id}`, { folder: 'Reading List' });
  assert.equal(moved.status, 200);
  assert.equal(moved.json.folder, 'Reading List');
  const afterMove = (await req('GET', `/changes?since=${encodeURIComponent(c1)}`)).json;
  assert.deepEqual(afterMove.sources.map(s => [s.id, s.folder]), [[id, 'Reading List']]);

  // Clearing folder with null advances /changes with folder: null
  const cleared = await req('PATCH', `/sources/${id}`, { folder: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.folder, null);
  const afterClear = (await req('GET', `/changes?since=${encodeURIComponent(afterMove.cursor)}`)).json;
  assert.deepEqual(afterClear.sources.map(s => [s.id, s.folder]), [[id, null]]);

  // Whitespace string also clears folder
  await req('PATCH', `/sources/${id}`, { folder: 'Design' });
  const blank = await req('PATCH', `/sources/${id}`, { folder: '   ' });
  assert.equal(blank.status, 200);
  assert.equal(blank.json.folder, null);

  // Folder longer than 60 characters is rejected
  const tooLong = await req('PATCH', `/sources/${id}`, { folder: 'a'.repeat(61) });
  assert.equal(tooLong.status, 400);

  // Initial changes query still sees cursor progression
  assert.notEqual(c0, afterClear.cursor);
});

test('OPML import stores folder for new feeds and OPML export groups filed feeds in nested outlines', async t => {
  const { dir, service, token, req } = await fixture(t);
  const auth = { 'X-Fn-Internet-Agent': token };

  const a = await req('POST', '/library/subscriptions/import', { url: SITE_A, name: 'Alpha', folder: 'Tech & "Science"' }, auth);
  assert.equal(a.status, 200);
  assert.equal(a.json.status, 'added');

  const b = await req('POST', '/library/subscriptions/import', { url: SITE_B, name: 'Beta', folder: 'Design' }, auth);
  assert.equal(b.status, 200);
  assert.equal(b.json.status, 'added');

  const c = await req('POST', '/library/subscriptions/import', { url: SITE_C, name: 'Gamma' }, auth);
  assert.equal(c.status, 200);
  assert.equal(c.json.status, 'added');

  // Re-importing an existing feed with a different folder preserves the existing folder
  const repeat = await req('POST', '/library/subscriptions/import', { url: SITE_A, name: 'Other', folder: 'Ignored' }, auth);
  assert.equal(repeat.status, 200);
  assert.equal(repeat.json.status, 'existing');

  const sources = new Map(service.sourceList({ connectorId: 'rss' }).items.map(s => [s.name, s]));
  assert.equal(sources.get('Alpha').folder, 'Tech & "Science"');
  assert.equal(sources.get('Beta').folder, 'Design');
  assert.equal(sources.get('Gamma').folder, null);

  // Export OPML groups Design before Tech & "Science" (alphabetical) and leaves Gamma directly under Websites
  const exported = await req('POST', '/library/subscriptions/export', { kind: 'rss' }, auth);
  assert.equal(exported.status, 201);
  assert.equal(exported.json.count, 3);
  const xml = readFileSync(join(dir, 'exports', exported.json.name), 'utf8');
  assert.ok(xml.includes('<outline text="Design">\n        <outline type="rss" text="Beta" xmlUrl="https://beta.testsite.org/feed.xml"/>\n      </outline>'));
  assert.ok(xml.includes('<outline text="Tech &amp; &quot;Science&quot;">\n        <outline type="rss" text="Alpha" xmlUrl="https://alpha.testsite.org/feed.xml"/>\n      </outline>'));
  assert.ok(xml.includes('      <outline type="rss" text="Gamma" xmlUrl="https://gamma.testsite.org/feed.xml"/>'));
  assert.ok(xml.indexOf('text="Design"') < xml.indexOf('text="Tech &amp;'));
});

test('removing and re-adding a source resets its folder', async t => {
  const { service } = await fixture(t);
  const created = service.sourceAdd({ connectorId: 'rss', name: 'Alpha', config: { url: SITE_A }, folder: 'News' });
  assert.equal(created.folder, 'News');
  await service.sourceRemove(created.id);
  const restored = service.sourceAdd({ connectorId: 'rss', name: 'Alpha', config: { url: SITE_A } });
  assert.equal(restored.id, created.id);
  assert.equal(restored.folder, null);
});
