import test from 'node:test';
import assert from 'node:assert/strict';
import { createXConnector } from '../dist/connectors/x.js';
import { createBlueskyConnector } from '../dist/connectors/bluesky.js';

const context = (token = 'synthetic-token') => ({ signal: new AbortController().signal, credential: key => key === 'x.bearerToken' ? token : undefined });
const source = (connectorId, config, cursor = null) => ({ id: 'synthetic-source', connectorId, config, name: 'Synthetic', cursor,
  enabled: true, weight: 1, createdAt: '2026-11-01T00:00:00Z', lastSyncedAt: null, lastError: null });
const did = 'did:plc:z72i7hdynmk6r22z27h6tvur';

test('X resolves once, normalizes bounded posts, and uses a cached since-id without backfill', async () => {
  const calls = [];
  const connector = createXConnector(async (url, options) => {
    calls.push({ url: new URL(url), options });
    if (url.includes('/by/username/')) return { data: { id: '12345', username: 'example' } };
    return { data: [
      { id: '999', text: 'First useful thought', created_at: '2026-11-01T12:00:00-07:00' },
      { id: '999', text: 'Duplicate' }, { id: 'bad/id', text: 'Invalid ID' },
      { id: '998', text: 'x'.repeat(1200), created_at: 'invalid' },
    ] };
  });
  const first = await connector.sync(source('x', { username: 'Example' }), context());
  assert.equal(first.items.length, 2);
  assert.deepEqual(first.items[0], { externalId: '999', kind: 'post', title: 'First useful thought', summary: 'First useful thought',
    url: 'https://x.com/example/status/999', author: '@example', publishedAt: '2026-11-01T19:00:00.000Z' });
  assert.equal(first.items[1].title.length, 300); assert.equal(first.items[1].summary.length, 1000);
  assert.equal(first.items[1].publishedAt, undefined);
  assert.deepEqual(first.cursor, { username: 'example', userId: '12345', sinceId: '999' });
  assert.equal(calls[1].url.searchParams.get('max_results'), '10');
  assert.equal(calls[1].url.searchParams.get('exclude'), 'retweets,replies');
  await connector.sync(source('x', { username: 'example' }, first.cursor), context());
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url.searchParams.get('since_id'), '999');
  assert.ok(calls.every(call => call.options.bearerToken === 'synthetic-token'));
});

test('X distinguishes missing credentials, empty feeds, invalid responses, and cancellation', async () => {
  let count = 0;
  const connector = createXConnector(async () => { count++; return { meta: { result_count: 0 } }; });
  const account = source('x', { username: 'example' }, { username: 'example', userId: '12345', sinceId: '999' });
  await assert.rejects(connector.sync(account, { ...context(), credential: () => undefined }), /Connect your X account or add a developer bearer token/);
  assert.equal(count, 0);
  assert.deepEqual(await connector.sync(account, context()), { items: [], cursor: account.cursor });
  const bad = createXConnector(async () => ({ errors: [{ detail: 'synthetic private response' }] }));
  await assert.rejects(bad.sync(account, context()), error => error.message === 'X returned an invalid posts response.');
  const aborted = new AbortController(); aborted.abort(new Error('Canceled'));
  await assert.rejects(connector.sync(account, { signal: aborted.signal, credential: () => 'token' }), /Canceled/);
  assert.equal(count, 1);
});

test('X source config never accepts credentials or endpoint injection and limits each request', async () => {
  const connector = createXConnector(async () => { throw new Error('unexpected fetch'); });
  for (const config of [{ username: '@example' }, { username: '../tweets' }, { username: 'a'.repeat(16) },
    { username: 'example', bearerToken: 'secret' }, { username: 'example', limit: 4 }, { username: 'example', limit: 21 }]) {
    assert.equal(connector.configSchema.safeParse(config).success, false);
    await assert.rejects(connector.sync(source('x', config), context()));
  }
  assert.equal(connector.credentials[0].id, 'x.bearerToken');
  assert.equal(connector.credentials[0].required, true);
});

test('Bluesky reads public posts without credentials and omits malformed links and unnamed reposts', async () => {
  let request;
  const post = (rkey, body, extra = {}) => ({ uri: `at://${did}/app.bsky.feed.post/${rkey}`,
    author: { did, handle: 'example.bsky.social' }, record: { text: body, createdAt: '2026-11-01T13:00:00Z' }, ...extra });
  const connector = createBlueskyConnector(async (url, options) => {
    request = { url: new URL(url), options };
    return { feed: [
      { post: post('one', 'A small, useful post') }, { post: post('one', 'Duplicate') },
      { post: post('repost', 'Someone else'), reason: { $type: 'app.bsky.feed.defs#reasonRepost' } },
      { post: post('bad', 'Wrong identity', { author: { did: 'did:plc:other', handle: 'example.bsky.social' } }) },
      { post: post('../bad', 'Unsafe route') }, { post: post('empty', '') },
    ] };
  });
  const batch = await connector.sync(source('bluesky', { actor: 'example.bsky.social' }), context());
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].externalId, `at://${did}/app.bsky.feed.post/one`);
  assert.equal(batch.items[0].url, `https://bsky.app/profile/${encodeURIComponent(did)}/post/one`);
  assert.equal(batch.items[0].author, '@example.bsky.social');
  assert.equal(batch.items[0].kind, 'post');
  assert.equal(request.url.origin, 'https://public.api.bsky.app');
  assert.equal(request.url.searchParams.get('actor'), 'example.bsky.social');
  assert.equal(request.url.searchParams.get('limit'), '30');
  assert.equal(request.url.searchParams.get('filter'), 'posts_with_replies');
  assert.equal(request.options.bearerToken, undefined); assert.equal(request.options.apiKey, undefined);
});

test('Bluesky validates actors and distinguishes empty feeds from provider failures', async () => {
  const connector = createBlueskyConnector(async () => ({ feed: [] }));
  assert.deepEqual(await connector.sync(source('bluesky', { actor: did }), context()), { items: [] });
  for (const config of [{ actor: '@example' }, { actor: 'https://bsky.app/profile/example' }, { actor: 'x\n.example' }, { actor: 'example.bsky.social', password: 'secret' }]) {
    assert.equal(connector.configSchema.safeParse(config).success, false);
    await assert.rejects(connector.sync(source('bluesky', config), context()));
  }
  for (const response of [null, {}, { error: 'Private upstream detail' }, { feed: 'not-array' }]) {
    await assert.rejects(createBlueskyConnector(async () => response).sync(source('bluesky', { actor: 'example.bsky.social' }), context()), error => error.message === 'Bluesky returned an invalid author feed.');
  }
});
