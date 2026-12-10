// People across X, Bluesky, and Mastodon: one list, one favorite per person, paging that survives changes, and nothing
// that reaches a provider. Every connector here is a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const post = (handle, text, extra = {}) => ({ externalId: `${handle}-${text}`, url: `https://example.com/${handle}/${encodeURIComponent(text)}`, title: text, kind: 'post', author: `@${handle}`,
  publishedAt: extra.at ?? '2026-11-01T12:00:00.000Z', post: { text, links: [], media: [], author: { name: handle, handle }, ...(extra.repostedBy ? { repostedBy: { name: 'Someone', handle: extra.repostedBy } } : {}) } });

function library(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-people-'));
  plainLibrary(join(dir, 'data'));
  let syncs = 0;
  const feeds = new Map();
  const stub = (id, config) => ({ id, name: id, description: 'Synthetic', configSchema: config, sync: async source => { syncs++; return { items: feeds.get(source.name) ?? [] }; } });
  const connectors = [
    stub('x', z.object({ username: z.string() }).strict()),
    stub('bluesky', z.object({ actor: z.string() }).strict()),
    stub('mastodon', z.object({ instance: z.string(), accountId: z.string() }).strict()),
    stub('rss', z.object({ url: z.string() }).strict()),
  ];
  const service = new InternetService(join(dir, 'data'), connectors);
  t.after(() => { try { service.close(); } catch { /* closed by the test */ } rmSync(dir, { recursive: true, force: true }); });
  const add = (connectorId, name, config) => service.sourceAdd({ connectorId, name, config });
  return { dir, data: join(dir, 'data'), service, feeds, add, syncs: () => syncs };
}

async function cast(f) {
  const ann = f.add('x', 'Ann Lee', { username: 'annlee' });
  const bob = f.add('bluesky', 'Bob Park', { actor: 'did:plc:bob' });
  // Mastodon people only come from follows, so this one is put in place as a follow check would.
  f.service.store.db.prepare("INSERT INTO sources(id, connector_id, name, config, created_at) VALUES ('cat-id', 'mastodon', 'cat', ?, '2026-11-01T00:00:00Z')").run(JSON.stringify({ instance: 'mastodon.example', accountId: '3' }));
  const cat = f.service.sourceRead('cat-id');
  const dan = f.add('bluesky', 'Dan Ito', { actor: 'did:plc:dan' });
  f.add('rss', 'A Website', { url: 'https://example.com/feed' });
  f.feeds.set('Bob Park', [post('bob.example.com', 'older', { at: '2026-11-01T10:00:00.000Z' }), post('newbob.example.com', 'newer'), post('someone.else', 'a repost', { at: '2026-11-02T00:00:00.000Z', repostedBy: 'newbob.example.com' })]);
  f.feeds.set('cat', [post('cat@mastodon.example', 'hello')]);
  for (const source of [bob, cat]) await f.service.sync(source.id);
  const db = f.service.store.db;
  db.prepare("INSERT INTO account_sources(source_id, provider, account_id, remote_id, present) VALUES (?, 'bluesky', 'did:plc:me', 'did:plc:bob', 1), (?, 'bluesky', 'did:plc:me', 'did:plc:dan', 0)").run(bob.id, dan.id);
  return { ann, bob, cat, dan };
}

test('one list across networks, by name, with handles from their own newest post', async t => {
  const f = library(t);
  const { ann, bob, cat, dan } = await cast(f);
  const page = f.service.people();
  assert.deepEqual(page.items.map(person => person.name), ['Ann Lee', 'Bob Park', 'cat', 'Dan Ito'], 'websites are not people, and case does not change the order');
  assert.equal(page.total, 4);
  const by = Object.fromEntries(page.items.map(person => [person.id, person]));
  assert.equal(by[ann.id].handle, 'annlee', "X's handle comes from its setup");
  assert.equal(by[bob.id].handle, 'newbob.example.com', 'their newest post of their own, so a rename follows, and a repost of someone else does not count');
  assert.equal(by[cat.id].handle, 'cat@mastodon.example');
  assert.equal(by[dan.id].handle, null, 'no post yet');
  assert.equal(by[bob.id].following, true);
  assert.equal(by[dan.id].following, false, 'no longer followed');
  assert.equal(by[ann.id].following, null, 'added by hand');
  assert.equal(by[bob.id].network, 'bluesky');
  assert.ok(by[bob.id].lastCollectedAt);

  assert.deepEqual(f.service.people({ network: 'bluesky' }).items.map(person => person.name), ['Bob Park', 'Dan Ito']);
  assert.deepEqual(f.service.people({ query: 'NEWBOB' }).items.map(person => person.name), ['Bob Park'], 'a handle finds them');
  assert.deepEqual(f.service.people({ query: '100%_' }).items, [], 'search words are only words');
  f.service.sourceUpdate(cat.id, { enabled: false });
  assert.deepEqual(f.service.people({ collecting: false }).items.map(person => person.name), ['cat']);
  assert.throws(() => f.service.people({ after: 'not-a-position!' }), /after value/);
  assert.throws(() => f.service.people({ network: 'youtube' }));
});

test('paging continues after a position, so favoriting or pausing while paging skips no one', async t => {
  const f = library(t);
  const added = [];
  for (const name of ['Ada', 'Ben', 'Cy', 'Di', 'Ed', 'Fay']) added.push(f.add('bluesky', name, { actor: `did:plc:${name}` }));
  for (const person of added) f.service.personFavorite(person.id, true);
  const first = f.service.people({ favorite: true, limit: 2 });
  assert.deepEqual(first.items.map(person => person.name), ['Ada', 'Ben']);
  for (const person of first.items) f.service.personFavorite(person.id, false);
  const second = f.service.people({ favorite: true, limit: 2, after: first.nextAfter });
  assert.deepEqual(second.items.map(person => person.name), ['Cy', 'Di'], 'an offset would have skipped two');
  const third = f.service.people({ favorite: true, limit: 2, after: second.nextAfter });
  assert.deepEqual(third.items.map(person => person.name), ['Ed', 'Fay']);
  assert.equal(third.nextAfter, null);
});

test('whoever posted most recently comes first, each with their newest post and what is unread, and paging holds', async t => {
  const f = library(t);
  const { ann, bob, cat, dan } = await cast(f);
  const page = f.service.people({ sort: 'recent' });
  assert.deepEqual(page.items.slice(0, 2).map(person => person.name), ['Bob Park', 'cat'], 'newest post first');
  assert.deepEqual(page.items.slice(2).map(person => person.name).sort(), ['Ann Lee', 'Dan Ito'], 'people with no posts yet come last');
  const by = Object.fromEntries(page.items.map(person => [person.id, person]));
  assert.deepEqual(by[bob.id].latest, { at: '2026-11-02T00:00:00.000Z', text: 'a repost' }, 'the newest thing in their list, which is what their page opens to');
  assert.equal(by[bob.id].unread, 3);
  assert.deepEqual(by[cat.id].latest, { at: '2026-11-01T12:00:00.000Z', text: 'hello' });
  assert.equal(by[ann.id].latest, null);
  assert.equal(by[ann.id].unread, 0);
  assert.equal(f.service.person(dan.id).latest, null, 'one person carries the same');
  const newest = f.service.itemList({ sourceId: bob.id }).items[0];
  f.service.itemUpdate(newest.id, { read: true });
  assert.equal(f.service.person(bob.id).unread, 2);

  const seen = [];
  let after;
  do {
    const part = f.service.people({ sort: 'recent', limit: 1, ...(after ? { after } : {}) });
    seen.push(...part.items.map(person => person.id));
    after = part.nextAfter;
  } while (after);
  assert.equal(seen.length, 4, 'one at a time reaches everyone, with and without posts');
  assert.equal(new Set(seen).size, 4, 'and no one twice');
  assert.deepEqual(seen.slice(0, 2), [bob.id, cat.id]);
  assert.throws(() => f.service.people({ sort: 'recent', after: f.service.people({ limit: 1 }).nextAfter }), /after value/, 'a position by name is not one in this order');
  assert.throws(() => f.service.people({ after: f.service.people({ sort: 'recent', limit: 1 }).nextAfter }), /after value/);
  assert.throws(() => f.service.people({ sort: 'loudest' }));
});

test('posts from everyone in one list, newest first, without anyone who is quieted', async t => {
  const f = library(t);
  const { bob, cat } = await cast(f);
  const website = f.service.sourceList().items.find(source => source.connectorId === 'rss');
  f.feeds.set('A Website', [{ externalId: 'article', url: 'https://example.com/article', title: 'An article', kind: 'article', publishedAt: '2026-11-03T00:00:00.000Z' }]);
  await f.service.sync(website.id);
  const before = f.syncs();

  const all = f.service.peoplePosts();
  assert.equal(all.total, 4, 'a website is not a person');
  assert.equal(all.items[0].title, 'a repost');
  assert.equal(all.items.at(-1).title, 'older');
  assert.deepEqual(all.items.map(item => item.title).sort(), ['a repost', 'hello', 'newer', 'older']);
  assert.deepEqual(f.service.peoplePosts({ network: 'mastodon' }).items.map(item => item.title), ['hello']);
  assert.deepEqual(f.service.peoplePosts({ query: 'newer' }).items.map(item => item.title), ['newer']);

  const first = f.service.peoplePosts({ limit: 1 });
  assert.ok(first.nextAfter);
  const rest = f.service.peoplePosts({ limit: 10, after: first.nextAfter });
  assert.equal(rest.items.length, 3);
  assert.ok(!rest.items.some(item => item.id === first.items[0].id));
  assert.equal(rest.nextAfter, null);

  f.service.personFavorite(cat.id, true);
  assert.deepEqual(f.service.peoplePosts({ favorite: true }).items.map(item => item.title), ['hello']);
  assert.equal(f.service.peoplePosts({ favorite: false }).total, 3);

  assert.equal(f.service.peoplePostsMarkRead({ network: 'mastodon' }).marked, 1, 'marks what the list shows');
  assert.equal(f.service.peoplePosts({ unread: true }).total, 3);
  assert.equal(f.service.itemList({ sourceId: website.id, unread: true }).total, 1, 'and nothing else');

  f.service.sourceUpdate(bob.id, { enabled: false });
  assert.deepEqual(f.service.peoplePosts().items.map(item => item.title), ['hello'], 'someone quieted leaves the list');
  assert.equal(f.service.peoplePostsMarkRead().marked, 0);
  assert.equal(f.service.itemList({ sourceId: bob.id, unread: true }).total, 3, 'their posts stay as they were, on their own page');
  assert.equal(f.syncs(), before, 'reading the list collects nothing');
  assert.throws(() => f.service.peoplePosts({ network: 'youtube' }));
  assert.throws(() => f.service.peoplePosts({ after: 'not-a-position!' }), /after value/);
  assert.throws(() => f.service.peoplePostsMarkRead({ sourceId: bob.id }), 'only what the list can show');
});

test('a favorite is local, free, capped, and only for people; X reads the same favorite', async t => {
  const f = library(t);
  const { ann, bob } = await cast(f);
  const before = f.syncs();
  assert.equal(f.service.personFavorite(ann.id, true).favorite, true);
  assert.equal(f.service.personFavorite(bob.id, true).favorite, true);
  assert.equal(f.syncs(), before, 'nothing is collected');
  assert.deepEqual(f.service.store.xFeedState('any-account').settings.favorites, [ann.id], "X's ranking reads the same favorite");
  const website = f.service.sourceList().items.find(source => source.connectorId === 'rss');
  assert.throws(() => f.service.personFavorite(website.id, true), /Only people/);
  assert.throws(() => f.service.personFavorite('missing', true), /Source not found/);
  const db = f.service.store.db;
  for (let index = 0; index < 499; index++) db.prepare("INSERT INTO sources(id, connector_id, name, config, created_at, favorite) VALUES (?, 'x', ?, ?, '2026-11-01T00:00:00Z', 1)").run(`x${index}`, `Person ${index}`, JSON.stringify({ username: `p${index}` }));
  const extra = f.add('x', 'One Too Many', { username: 'toomany' });
  assert.throws(() => f.service.personFavorite(extra.id, true), /up to 500 favorites/);
  assert.equal(f.service.personFavorite(ann.id, true).favorite, true, 'one already a favorite stays one');
});

test('HTTP and the CLI list people and set a favorite, and pausing stays on the sources route', async t => {
  const f = library(t);
  const { bob } = await cast(f);
  const assets = join(f.dir, 'assets');
  mkdirSync(assets);
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>Fixture</title>');
  const server = createWebServer(f.service, { assetsDirectory: assets });
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const call = (path, options = {}) => new Promise((resolve, reject) => {
    const body = options.json === undefined ? undefined : JSON.stringify(options.json);
    const headers = body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(options.marker === false ? {} : { 'x-fn-internet': '1' }) } : {};
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method: options.method ?? 'GET', headers, agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body);
  });
  const listed = await call('/api/v1/people?network=bluesky&limit=1');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.data.items.map(person => person.name), ['Bob Park']);
  assert.ok(listed.data.nextAfter);
  assert.equal((await call(`/api/v1/people?after=${listed.data.nextAfter}&network=bluesky`)).data.items[0].name, 'Dan Ito');
  assert.equal((await call('/api/v1/people?favorite=maybe')).status, 400);
  assert.equal((await call('/api/v1/people?colour=red')).status, 400);
  assert.equal((await call(`/api/v1/people/${bob.id}`, { method: 'PATCH', json: { favorite: true }, marker: false })).status, 403);
  assert.equal((await call(`/api/v1/people/${bob.id}`, { method: 'PATCH', json: { favorite: true, enabled: false } })).status, 400, 'pausing is not done here');
  const set = await call(`/api/v1/people/${bob.id}`, { method: 'PATCH', json: { favorite: true } });
  assert.equal(set.status, 200);
  assert.equal(set.data.favorite, true);
  assert.equal((await call('/api/v1/people/missing', { method: 'PATCH', json: { favorite: true } })).status, 404);
  assert.deepEqual((await call('/api/v1/people?favorite=true')).data.items.map(person => person.name), ['Bob Park']);
  const recent = await call('/api/v1/people?sort=recent&limit=1');
  assert.equal(recent.data.items[0].name, 'Bob Park');
  assert.equal(recent.data.items[0].latest.text, 'a repost');
  assert.equal((await call(`/api/v1/people?sort=recent&after=${recent.data.nextAfter}`)).data.items[0].name, 'cat');
  assert.equal((await call(`/api/v1/people?after=${recent.data.nextAfter}`)).status, 400, 'a position belongs to the order that gave it');

  const posts = await call('/api/v1/people/posts?network=bluesky&limit=2');
  assert.equal(posts.status, 200, 'the list of posts is not a person called posts');
  assert.deepEqual(posts.data.items.map(item => item.title), ['a repost', 'newer']);
  assert.equal(posts.data.total, 3);
  assert.equal((await call(`/api/v1/people/posts?network=bluesky&after=${posts.data.nextAfter}`)).data.items[0].title, 'older');
  assert.equal((await call('/api/v1/people/posts?colour=red')).status, 400);
  assert.equal((await call('/api/v1/people/posts?unread=maybe')).status, 400);
  assert.equal((await call('/api/v1/people/posts/mark-read', { method: 'POST', json: { network: 'bluesky' }, marker: false })).status, 403);
  assert.equal((await call('/api/v1/people/posts/mark-read', { method: 'POST', json: { connectorId: 'rss' } })).status, 400);
  assert.deepEqual((await call('/api/v1/people/posts/mark-read', { method: 'POST', json: { network: 'bluesky' } })).data, { marked: 3 });
  assert.equal((await call('/api/v1/people/posts?unread=true')).data.total, 1, "Mastodon's post is still unread");

  await closeWebServer(server);
  f.service.close();
  const page = await runCli(['--data-dir', f.data, 'people', 'list', '--favorite', 'true']);
  assert.deepEqual(page.items.map(person => person.name), ['Bob Park']);
  const changed = await runCli(['--data-dir', f.data, 'people', 'update', bob.id, '--favorite', 'false']);
  assert.equal(changed.favorite, false);
  await assert.rejects(runCli(['--data-dir', f.data, 'people', 'update', bob.id]), /--favorite/);
});
