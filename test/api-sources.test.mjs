import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod/v4';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const SECRET = 'private-feed-token-0123456789';

/** A website whose feed address carries a private token, a podcast, and a person, each with synthetic items. */
async function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-api-sources-'))));
  const items = (name, count) => Array.from({ length: count }, (_, index) => ({ externalId: `${name}-${index}`, url: `https://example.com/${encodeURIComponent(name)}/${index}`, title: `${name} ${index}`, kind: 'article' }));
  const connector = id => ({ id, name: id, description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => ({ items: items(source.name, source.name === 'A Show' ? 2 : 4) }) });
  const service = new InternetService(dir, ['rss', 'podcast', 'x'].map(connector));
  const site = service.sourceAdd({ connectorId: 'rss', name: 'Members Weekly', config: { url: `https://www.members.example.com/feed.xml?key=${SECRET}` } });
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'A Show', config: { url: 'https://feeds.example.org/show' } });
  const person = service.sourceAdd({ connectorId: 'x', name: 'Ada Example', config: { username: 'ada_example', limit: 10 } });
  for (const source of [site, show, person]) await service.sync(source.id);
  const [first, second] = service.itemList({ sourceId: site.id, limit: 10 }).items;
  service.itemUpdate(first.id, { read: true });
  service.itemUpdate(second.id, { saved: true });
  service.personFavorite(person.id, true);
  service.sourceUpdate(show.id, { enabled: false });
  const server = createWebServer(service, {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await closeWebServer(server); try { service.close(); } catch { /* Closed with the server. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async path => { const response = await fetch(base + path); return { status: response.status, text: await response.clone().text(), json: await response.json().catch(() => null) }; };
  return { service, site, show, person, get };
}

test('a source says where it comes from and what it holds, and never its address', async t => {
  const { site, show, person, get } = await library(t);
  const list = await get('/sources');
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(SECRET), 'a private feed address stays private');
  assert.ok(!list.text.includes('feed.xml'));
  const by = Object.fromEntries(list.json.items.map(source => [source.id, source]));
  assert.deepEqual([by[site.id].where, by[site.id].items, by[site.id].unread, by[site.id].saved, by[site.id].favorite, by[site.id].managedBy, by[site.id].following], ['members.example.com', 4, 3, 1, false, null, null]);
  assert.deepEqual([by[show.id].where, by[show.id].items, by[show.id].enabled], ['feeds.example.org', 2, false]);
  assert.deepEqual([by[person.id].where, by[person.id].favorite, by[person.id].items], ['@ada_example', true, 4]);
  for (const source of list.json.items) { assert.equal(source.config, undefined); assert.equal(source.cursor, undefined); }
});

test('one source can be read by itself, and the list can be narrowed', async t => {
  const { site, person, get } = await library(t);
  const one = await get(`/sources/${site.id}`);
  assert.equal(one.status, 200);
  assert.deepEqual([one.json.id, one.json.where, one.json.unread], [site.id, 'members.example.com', 3]);
  assert.ok(!one.text.includes(SECRET));
  assert.equal((await get('/sources/nothing-with-this-id')).status, 404);
  assert.deepEqual((await get('/sources?connectorId=x')).json.items.map(source => source.id), [person.id]);
  assert.deepEqual((await get('/sources?query=members')).json.items.map(source => source.id), [site.id]);
  assert.equal((await get('/sources?connectorId=x&query=members')).json.items.length, 0);
  assert.equal((await get('/sources?other=1')).status, 400);
});

test('status counts each section as well as the whole library', async t => {
  const { get } = await library(t);
  const { json } = await get('/status');
  assert.deepEqual(json.sections, {
    rss: { sources: 1, collecting: 1, items: 4, unread: 3, saved: 1 },
    podcast: { sources: 1, collecting: 0, items: 2, unread: 2, saved: 0 },
    x: { sources: 1, collecting: 1, items: 4, unread: 4, saved: 0 },
  });
  const sum = key => Object.values(json.sections).reduce((total, section) => total + section[key], 0);
  assert.deepEqual([sum('items'), sum('unread'), sum('saved'), sum('sources')], [json.total, json.unread, json.saved, json.sourceCount], 'the sections add up to the totals');
});

test('X\'s feed says what the allowance counted over a week and a month', async t => {
  const { get } = await library(t);
  const { status, json } = await get('/x/feed?limit=1');
  assert.equal(status, 200);
  assert.deepEqual(json.spent, { last7DaysMicros: 0, last30DaysMicros: 0 });
});
