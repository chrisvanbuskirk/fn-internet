// People's pictures and pages: collecting Bluesky keeps someone's picture current, pictures are kept on disk for every
// client, and a person's page on their network is built by the core. Every provider here is a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { profileUrl } from '../dist/core/profiles.js';
import { createBlueskyConnector } from '../dist/connectors/bluesky.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDVQAAAAASUVORK5CYII=', 'base64');
const bob = `did:plc:${'b'.repeat(24)}`;
const other = `did:plc:${'o'.repeat(24)}`;
const context = () => ({ signal: AbortSignal.timeout(5000), credential: () => undefined });
const authored = (did, handle, avatar, text) => ({ uri: `at://${did}/app.bsky.feed.post/${text.replace(/\W/g, '')}`, author: { did, handle, avatar }, record: { text, createdAt: '2026-11-07T12:00:00.000Z' } });

function library(t, { feed = [], fetched = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-people-photos-'));
  const data = join(dir, 'data');
  plainLibrary(data);
  const api = async address => {
    const url = new URL(address);
    if (!url.pathname.endsWith('getAuthorFeed')) throw new Error('An unrelated provider was requested');
    return { feed: feed.slice() };
  };
  const images = async (url) => { fetched.push(url); return { body: png, contentType: 'image/png' }; };
  const open = () => new InternetService(data, [createBlueskyConnector(api), {
    id: 'x', name: 'X', description: 'Synthetic', configSchema: z.object({ username: z.string() }).strict(), sync: async () => ({ items: [] }),
  }], {}, images);
  const services = [open()];
  t.after(() => { for (const service of services) { try { service.close(); } catch { /* closed by the test */ } } rmSync(dir, { recursive: true, force: true }); });
  return { data, fetched, feed, service: services[0], reopen: () => { services.at(-1).close(); services.push(open()); return services.at(-1); } };
}

test('a person\'s page is built from what was stored, and only from parts that pass', () => {
  for (const [network, config, handle, expected] of [
    ['x', { username: 'annlee' }, 'annlee', 'https://x.com/annlee'],
    ['x', { username: 'ann lee' }, null, null],
    ['x', {}, 'annlee', null],
    ['bluesky', { actor: bob }, 'bob.example.com', `https://bsky.app/profile/${bob}`],
    ['bluesky', { actor: 'bob.example.com' }, null, 'https://bsky.app/profile/bob.example.com'],
    ['bluesky', { actor: 'javascript:alert(1)' }, null, null],
    ['mastodon', { instance: 'home.example', accountId: '3' }, 'cat@Mastodon.Example', 'https://mastodon.example/@cat'],
    ['mastodon', { instance: 'home.example', accountId: '3' }, 'cat', 'https://home.example/@cat'],
    ['mastodon', { instance: 'home.example', accountId: '3' }, null, null],
    ['mastodon', { instance: 'home.example', accountId: '3' }, 'cat@evil.example/path', null],
    ['mastodon', { instance: 'home.example', accountId: '3' }, 'ca/t@mastodon.example', null],
    ['rss', { url: 'https://example.com/feed' }, null, null],
  ]) assert.equal(profileUrl(network, config, handle), expected, `${network} ${JSON.stringify(config)} ${handle}`);
});

test('collecting Bluesky keeps someone\'s own picture, from their post or their repost, and never a stranger\'s', async () => {
  const strangerPost = authored(other, 'other.example.com', 'https://cdn.example.com/stranger.jpg', 'Not theirs');
  const sync = feed => createBlueskyConnector(async () => ({ feed })).sync({ config: { actor: bob } }, context());
  const repost = { reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: { did: bob, handle: 'bob.example.com', avatar: 'https://cdn.example.com/bob-new.jpg' }, indexedAt: '2026-11-07T13:00:00.000Z' }, post: strangerPost };
  assert.equal((await sync([repost])).avatarUrl, 'https://cdn.example.com/bob-new.jpg', 'a repost they made carries their picture, not the author\'s');
  assert.equal((await sync([{ post: authored(bob, 'bob.example.com', 'https://cdn.example.com/bob.jpg', 'Their own') }])).avatarUrl, 'https://cdn.example.com/bob.jpg');
  assert.equal((await sync([{ post: strangerPost }])).avatarUrl, undefined, 'a post by someone else is no picture of them');
  assert.equal((await sync([{ post: authored(bob, 'bob.example.com', 'http://127.0.0.1/private.jpg', 'Local') }])).avatarUrl, undefined, 'only a public HTTPS picture');
  // A handle stored instead of a DID matches too, whatever its case.
  const byHandle = await createBlueskyConnector(async () => ({ feed: [{ post: authored(bob, 'Bob.Example.com', 'https://cdn.example.com/bob.jpg', 'Handle') }] })).sync({ config: { actor: 'bob.example.com' } }, context());
  assert.equal(byHandle.avatarUrl, 'https://cdn.example.com/bob.jpg');
});

test('a refresh fills in a picture a follow check never stored, and People shows it', async t => {
  const f = library(t, { feed: [{ post: authored(bob, 'bob.example.com', 'https://cdn.example.com/bob.jpg', 'Hello there') }] });
  const source = f.service.sourceAdd({ connectorId: 'bluesky', name: 'Bob Park', config: { actor: bob } });
  assert.equal(f.service.people().items[0].avatar, false);
  await f.service.sync(source.id);
  const [person] = f.service.people().items;
  assert.equal(person.avatar, true);
  assert.equal(person.profileUrl, `https://bsky.app/profile/${bob}`);
  assert.equal(f.service.store.sourceAvatar(source.id), 'https://cdn.example.com/bob.jpg');
  // A refresh with nothing of theirs keeps the picture it has.
  f.feed.splice(0, 1, { post: authored(other, 'other.example.com', 'https://cdn.example.com/stranger.jpg', 'Someone else') });
  await f.service.sync(source.id);
  assert.equal(f.service.store.sourceAvatar(source.id), 'https://cdn.example.com/bob.jpg');
});

test('pictures are kept on disk, one for each person, privately, and go with the person', async t => {
  const f = library(t);
  const source = f.service.sourceAdd({ connectorId: 'x', name: 'Ann Lee', config: { username: 'annlee' } });
  f.service.store.db.prepare('UPDATE sources SET avatar_url = ? WHERE id = ?').run('https://cdn.example.com/ann.png', source.id);
  const first = await f.service.sourceAvatar(source.id);
  assert.deepEqual(first.body, png);
  assert.equal(f.fetched.length, 1);
  const folder = join(f.data, 'images', 'people');
  const kept = () => readdirSync(folder).filter(name => name.startsWith(`${source.id}.`));
  assert.equal(kept().length, 1);
  if (process.platform !== 'win32') {
    assert.equal(statSync(folder).mode & 0o777, 0o700);
    assert.equal(statSync(join(folder, kept()[0])).mode & 0o777, 0o600);
  }
  // A fresh start has an empty memory, and still asks nobody.
  const reopened = f.reopen();
  const again = await reopened.sourceAvatar(source.id);
  assert.deepEqual(again.body, png);
  assert.equal(again.tag, first.tag);
  assert.equal(f.fetched.length, 1, 'read from disk');
  // A new picture replaces the old one.
  reopened.store.db.prepare('UPDATE sources SET avatar_url = ? WHERE id = ?').run('https://cdn.example.com/ann-new.png', source.id);
  const changed = await reopened.sourceAvatar(source.id);
  assert.notEqual(changed.tag, first.tag);
  assert.equal(f.fetched.length, 2);
  assert.equal(kept().length, 1, 'only the newest is kept');
  await reopened.sourceRemove(source.id);
  assert.equal(kept().length, 0, 'removing someone takes their picture too');
  assert.equal(existsSync(folder), true);
});

test('a client keeps its copy of a picture until it changes, and can read a person\'s page', async t => {
  const f = library(t);
  const source = f.service.sourceAdd({ connectorId: 'x', name: 'Ann Lee', config: { username: 'annlee' } });
  f.service.store.db.prepare('UPDATE sources SET avatar_url = ? WHERE id = ?').run('https://cdn.example.com/ann.png', source.id);
  const server = createWebServer(f.service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const get = (path, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, { headers });
  const picture = `/sources/${encodeURIComponent(source.id)}/avatar`;
  const first = await get(picture);
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.match(etag, /^"[0-9a-f]{32}"$/);
  const unchanged = await get(picture, { 'if-none-match': etag });
  assert.equal(unchanged.status, 304);
  assert.equal((await unchanged.arrayBuffer()).byteLength, 0);
  assert.equal((await get(picture, { 'if-none-match': '"other"' })).status, 200);
  const person = await (await get(`/people/${encodeURIComponent(source.id)}`)).json();
  assert.equal(person.name, 'Ann Lee');
  assert.equal(person.profileUrl, 'https://x.com/annlee');
  assert.equal(person.avatar, true);
  assert.equal((await get('/people/nope')).status, 404);
});
