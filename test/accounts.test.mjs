import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AccountManager, BUILT_IN_APPS, builtInAppsFromEnv } from '../dist/core/accounts.js';
import { CredentialStore } from '../dist/core/credentials.js';
import { OAuthTokenError, fetchApiJson, oauthTokenRequest } from '../dist/connectors/api-http.js';
import { createXConnector } from '../dist/connectors/x.js';
import { createYoutubeConnector } from '../dist/connectors/youtube.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const client = { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret' };
const channel = 'UC0123456789012345678901';
const scopes = { x: 'tweet.read users.read follows.read offline.access', youtube: 'https://www.googleapis.com/auth/youtube.readonly' };
const redirect = provider => `https://fixture.example.ts.net:8444/api/v1/accounts/${provider}/callback`;
function fixture(t, overrides = {}) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-accounts-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  let now = Date.now();
  const options = {
    builtInApps: {},
    now: () => now,
    tokenFetcher: async (provider, fields) => {
      calls.push({ provider, fields });
      return { token_type: 'bearer', access_token: `fixture-${provider}-access`, refresh_token: `fixture-${provider}-refresh`, expires_in: 3600, scope: scopes[provider] };
    },
    apiFetcher: async (url, options) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/2/users/me') return { data: { id: '123', username: 'fixture', name: 'Fixture X' } };
      if (parsed.pathname === '/youtube/v3/channels') return { items: [{ id: channel, snippet: { title: 'Fixture YouTube' } }] };
      throw new Error('Unexpected fixture request');
    },
    ...overrides,
  };
  const manager = new AccountManager(dir, options);
  return { manager, dir, calls, options, advance: ms => { now += ms; } };
}
async function connect(manager, provider) {
  manager.configure(provider, client);
  const start = manager.start(provider, redirect(provider));
  await manager.callback(provider, { state: start.state, code: 'fixture-code' }, redirect(provider));
  return start;
}

test('OAuth setup uses PKCE, exact callback, read scopes and private persisted credentials', async t => {
  const { manager, calls, dir } = fixture(t);
  assert.deepEqual(manager.statuses().items.map(x => x.status), ['needs_configuration', 'needs_configuration']);
  manager.configure('youtube', client);
  const start = manager.start('youtube', redirect('youtube'));
  const authorization = new URL(start.authorizationUrl);
  assert.equal(authorization.origin, 'https://accounts.google.com');
  assert.equal(authorization.searchParams.get('redirect_uri'), redirect('youtube'));
  assert.equal(authorization.searchParams.get('access_type'), 'offline');
  assert.equal(authorization.searchParams.get('prompt'), 'consent');
  assert.equal(authorization.searchParams.get('scope'), scopes.youtube);
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(!start.authorizationUrl.includes(client.clientSecret));
  const status = await manager.callback('youtube', { state: start.state, code: 'fixture-code' }, redirect('youtube'));
  assert.equal(status.connected, true);
  assert.equal(status.account.name, 'Fixture YouTube');
  assert.equal(authorization.searchParams.get('code_challenge'), createHash('sha256').update(calls[0].fields.codeVerifier).digest('base64url'));
  assert.equal(calls[0].fields.redirectUri, redirect('youtube'));
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'credentials', 'account-youtube.secret')).mode & 0o777, 0o600);
  assert.ok(readFileSync(join(dir, 'credentials', 'account-youtube.secret'), 'utf8').includes('fixture-youtube-refresh'));
  assert.ok(!JSON.stringify(manager.statuses()).includes('fixture-youtube-access'));
  assert.ok(!JSON.stringify(manager.statuses()).includes(client.clientSecret));
  assert.equal(new AccountManager(dir).statuses().items[1].connected, true);
  assert.equal(new CredentialStore(dir).statuses().items.length, 11, 'OAuth records are not generic credentials');
  for (const url of ['https://evil.example/api/v1/accounts/youtube/callback', `${redirect('youtube')}?redirect=evil`, 'http://0.0.0.0:4317/api/v1/accounts/youtube/callback']) assert.throws(() => manager.start('youtube', url), /callback URL/);
});

test('OAuth state expires, binds provider/redirect, consumes failures, and rejects replay', async t => {
  const { manager, advance, calls } = fixture(t);
  manager.configure('x', client);
  const expired = manager.start('x', redirect('x'));
  advance(600_001);
  await assert.rejects(manager.callback('x', { state: expired.state, code: 'code' }, redirect('x')), /expired/);
  const wrongProvider = manager.start('x', redirect('x'));
  await assert.rejects(manager.callback('youtube', { state: wrongProvider.state, code: 'code' }, redirect('youtube')), /did not match/);
  const denied = manager.start('x', redirect('x'));
  await assert.rejects(manager.callback('x', { state: denied.state, error: '<untrusted provider text>' }, redirect('x')), /not granted/);
  await assert.rejects(manager.callback('x', { state: denied.state, code: 'code' }, redirect('x')), /expired/);
  assert.equal(calls.length, 0);
  const success = await connect(manager, 'x');
  await assert.rejects(manager.callback('x', { state: success.state, code: 'code' }, redirect('x')), /expired/);
  assert.equal(calls.length, 1);
});

test('refresh is serialized across managers, rotates tokens and drops revoked authorization', async t => {
  const fixtureState = fixture(t);
  const { manager, dir, calls, options, advance } = fixtureState;
  await connect(manager, 'x');
  advance(3600_001);
  const second = new AccountManager(dir, options);
  assert.deepEqual(await Promise.all([manager.accessToken('x'), second.accessToken('x')]), ['fixture-x-access', 'fixture-x-access']);
  assert.equal(calls.length, 2, 'only one refresh exchange across concurrent managers');
  assert.equal(calls[1].fields.grantType, 'refresh_token');
  advance(3600_001);
  const revoked = new AccountManager(dir, { ...options, tokenFetcher: async () => { throw new OAuthTokenError('invalid_grant'); } });
  await assert.rejects(revoked.accessToken('x'), /expired or was revoked/);
  assert.equal(manager.statuses().items[0].status, 'needs_authorization');
  assert.equal(await manager.accessToken('x'), undefined);
});

test('changed clients invalidate old authorization and pending states; secret errors stay private', async t => {
  const { manager, dir, options } = fixture(t);
  await connect(manager, 'youtube');
  const old = manager.start('youtube', redirect('youtube'));
  manager.configure('youtube', { ...client, clientSecret: 'replacement-secret' });
  assert.equal(manager.statuses().items[1].connected, false);
  await assert.rejects(manager.callback('youtube', { state: old.state, code: 'code' }, redirect('youtube')), /expired/);
  const broken = new AccountManager(dir, { ...options, tokenFetcher: async () => { throw new Error('fixture-secret-from-request'); } });
  const pending = broken.start('youtube', redirect('youtube'));
  await assert.rejects(broken.callback('youtube', { state: pending.state, code: 'code' }, redirect('youtube')), error => !error.message.includes('fixture-secret'));
});

test('refresh permission or client rejection requires authorization again, and stale locks recover once', async t => {
  const { manager, dir, options, advance } = fixture(t);
  await connect(manager, 'x');
  advance(3600_001);
  const stale = join(dir, 'credentials', 'account-x.lock');
  writeFileSync(stale, '', { mode: 0o600 });
  const old = new Date(Date.now() - 600_000); utimesSync(stale, old, old);
  const reduced = new AccountManager(dir, { ...options, tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'fixture-new-access', refresh_token: 'fixture-new-refresh', expires_in: 3600, scope: 'tweet.read users.read' }) });
  await assert.rejects(reduced.accessToken('x'), /permissions were not granted/);
  assert.equal(manager.statuses().items[0].status, 'needs_authorization');
  await connect(manager, 'x');
  advance(3600_001);
  const rejected = new AccountManager(dir, { ...options, tokenFetcher: async () => { throw new OAuthTokenError('invalid_client'); } });
  await assert.rejects(rejected.accessToken('x'), /rejected the OAuth client credentials/);
  assert.equal(manager.statuses().items[0].status, 'needs_authorization');
});

test('import uses authenticated bounded provider pages with stable identities and continuation', async t => {
  const base = fixture(t);
  await connect(base.manager, 'x');
  await connect(base.manager, 'youtube');
  const requested = [];
  const manager = new AccountManager(base.dir, { ...base.options, apiFetcher: async (value, options) => {
    const url = new URL(value); requested.push({ url, options });
    if (url.pathname.endsWith('/following')) return { data: [{ id: '456', username: 'Creator', name: 'Creator' }], meta: { next_token: 'next-x-page' } };
    return { items: [{ snippet: { title: 'A channel', resourceId: { channelId: channel } } }], nextPageToken: 'next-youtube-page' };
  } });
  const x = await manager.listFollowing('x', { cursor: 'previous-x-page' });
  assert.deepEqual(x, { items: [{ remoteId: '456', connectorId: 'x', name: 'Creator', config: { username: 'creator' } }], nextCursor: 'next-x-page' });
  assert.equal(requested[0].url.searchParams.get('max_results'), '50');
  assert.equal(requested[0].url.searchParams.get('pagination_token'), 'previous-x-page');
  assert.equal(requested[0].options.bearerToken, 'fixture-x-access');
  const youtube = await manager.listFollowing('youtube');
  assert.equal(youtube.items[0].config.channelId, channel);
  assert.equal(requested[1].url.searchParams.get('mine'), 'true');
  assert.equal(requested[1].url.searchParams.get('maxResults'), '50');
  assert.equal(requested[1].options.oauthProvider, 'youtube');
  assert.equal(youtube.nextCursor, 'next-youtube-page');
});

test('provider-scoped OAuth tokens reach feed connectors without API keys', async () => {
  const x = createXConnector(async (url, options) => {
    assert.equal(options.bearerToken, 'fixture-x-oauth');
    return url.includes('/by/username/') ? { data: { id: '123' } } : { data: [{ id: '456', text: 'Hello' }] };
  });
  const result = await x.sync({ config: { username: 'fixture' } }, { signal: AbortSignal.timeout(5000), accessToken: 'fixture-x-oauth', credential: () => undefined });
  assert.equal(result.items.length, 1);
  const youtube = createYoutubeConnector(undefined, async (url, options) => {
    assert.equal(options.bearerToken, 'fixture-youtube-oauth');
    assert.equal(options.oauthProvider, 'youtube');
    return url.includes('/channels?') ? { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU0123456789012345678901' } } }] } : { items: [{ snippet: { title: 'Fixture video' }, contentDetails: { videoId: '12345678901' } }] };
  });
  const videos = await youtube.sync({ config: { channelId: channel } }, { signal: AbortSignal.timeout(5000), accessToken: 'fixture-youtube-oauth', credential: () => undefined });
  assert.equal(videos.items.length, 1);
  await assert.rejects(fetchApiJson('https://www.googleapis.com/youtube/v3/subscriptions', { signal: AbortSignal.timeout(5000), bearerToken: 'fixture-x-oauth', oauthProvider: 'x' }), /cannot be sent/);
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/me', { signal: AbortSignal.timeout(5000), bearerToken: 'fixture-youtube-oauth', oauthProvider: 'youtube' }), /cannot be sent/);
});

const APP = { clientId: 'built-in-client-id' };
const signIn = async manager => {
  const start = manager.start('x', redirect('x'));
  return { start, status: await manager.callback('x', { state: start.state, code: 'fixture-code' }, redirect('x')) };
};

test('fn internet\'s own X app signs in with one click and keeps no secret', async t => {
  const { manager, calls, dir, advance } = fixture(t, { builtInApps: { x: { ...APP, owners: ['123'] } } });
  const before = manager.statuses().items;
  assert.deepEqual(before.map(item => [item.provider, item.status, item.clientConfigured, item.builtInAvailable, item.builtInApp]), [['x', 'needs_authorization', true, true, true], ['youtube', 'needs_configuration', false, false, false]]);
  const { start, status } = await signIn(manager);
  assert.equal(new URL(start.authorizationUrl).searchParams.get('client_id'), APP.clientId);
  assert.equal(new URL(start.authorizationUrl).searchParams.get('code_challenge_method'), 'S256', 'PKCE stands in for the secret');
  assert.equal(calls.at(-1).fields.clientId, APP.clientId);
  assert.equal(calls.at(-1).fields.clientSecret, undefined);
  assert.deepEqual([status.connected, status.builtInApp, status.account.id], [true, true, '123']);
  assert.equal(await manager.accessToken('x'), 'fixture-x-access');
  assert.deepEqual(new CredentialStore(dir).accountRead('x').client, { clientId: APP.clientId });
  // It refreshes the same way.
  advance(3_600_000);
  assert.equal(await manager.accessToken('x'), 'fixture-x-access');
  assert.equal(calls.at(-1).fields.grantType, 'refresh_token');
  assert.equal(calls.at(-1).fields.clientSecret, undefined);
});

test('a built-in app\'s token exchange sends no secret, and an app with one still does', () => {
  const fields = { clientId: 'client-id-1', grantType: 'refresh_token', refreshToken: 'fixture-refresh' };
  const open = oauthTokenRequest('x', fields);
  assert.equal(open.headers.Authorization, undefined);
  assert.equal(new URLSearchParams(open.body).get('client_id'), 'client-id-1', 'a public client names itself in the body');
  const closed = oauthTokenRequest('x', { ...fields, clientSecret: 'fixture-secret' });
  assert.match(closed.headers.Authorization, /^Basic /);
  assert.ok(!closed.body.includes('fixture-secret'));
  assert.throws(() => oauthTokenRequest('youtube', fields), /Incomplete/, 'Google requires one');
});

test('only its owner can sign in with it, because they pay for what it reads', async t => {
  const { manager } = fixture(t, { builtInApps: { x: { ...APP, owners: ['999'] } } });
  await assert.rejects(signIn(manager), /only for its owner/);
  const [x] = manager.statuses().items;
  assert.deepEqual([x.connected, x.status], [false, 'needs_authorization']);
  assert.equal(await manager.accessToken('x'), undefined, 'the sign-in was dropped');
  assert.equal(manager.accountIdentity('x'), undefined);

  const nobody = fixture(t, { builtInApps: { x: { ...APP, owners: [] } } });
  await assert.rejects(signIn(nobody.manager), /only for its owner/, 'an empty list is nobody, not everybody');
  const open = fixture(t, { builtInApps: { x: { ...APP, owners: 'everyone' } } });
  assert.equal((await signIn(open.manager)).status.connected, true);
});

test('X\'s follow count is only kept when it is a real count, and stays out of the account it reports', async t => {
  for (const [sent, kept] of [[327, 327], [0, 0], [-1, undefined], ['12', undefined], [1.5, undefined], [Number.MAX_VALUE, undefined], [undefined, undefined]]) {
    const urls = [];
    const { manager } = fixture(t, { apiFetcher: async url => {
      urls.push(new URL(url));
      return { data: { id: '123', username: 'fixture', name: 'Fixture X', public_metrics: { following_count: sent } } };
    } });
    await connect(manager, 'x');
    assert.equal(manager.followingCount('x'), kept);
    assert.equal(urls[0].searchParams.get('user.fields'), 'public_metrics');
    assert.deepEqual(manager.statuses().items.find(item => item.provider === 'x').account, { id: '123', username: 'fixture', name: 'Fixture X' });
  }
});

test('built-in X app is off by default in source and only enables for explicit numeric owner IDs via env', () => {
  assert.deepEqual(builtInAppsFromEnv({}), {});
  assert.deepEqual(builtInAppsFromEnv({ FN_INTERNET_X_CLIENT_ID: 'synthetic-client-id', FN_INTERNET_X_OWNERS: '@handle,not-numeric' }), {});
  const configured = builtInAppsFromEnv({ FN_INTERNET_X_CLIENT_ID: 'synthetic-client-id', FN_INTERNET_X_OWNERS: '12345, 67890' });
  assert.deepEqual(Object.keys(configured.x).sort(), ['clientId', 'owners']);
  assert.deepEqual(configured.x, { clientId: 'synthetic-client-id', owners: ['12345', '67890'] });
  if (BUILT_IN_APPS.x) {
    assert.ok(Array.isArray(BUILT_IN_APPS.x.owners) && BUILT_IN_APPS.x.owners.every(owner => /^\d+$/.test(owner)));
  }
});

test('someone\'s own X app comes first, and going back signs out', async t => {
  const { manager, calls } = fixture(t, { builtInApps: { x: { ...APP, owners: ['123'] } } });
  await connect(manager, 'x');
  const [own] = manager.statuses().items;
  assert.deepEqual([own.connected, own.builtInAvailable, own.builtInApp], [true, true, false]);
  assert.equal(calls.at(-1).fields.clientSecret, client.clientSecret);
  const back = manager.useBuiltIn('x');
  assert.deepEqual([back.connected, back.builtInApp, back.status], [false, true, 'needs_authorization']);
  assert.equal(await manager.accessToken('x'), undefined);
  assert.equal((await signIn(manager)).status.connected, true);
  assert.equal(calls.at(-1).fields.clientSecret, undefined);

  const none = fixture(t);
  assert.throws(() => none.manager.useBuiltIn('x'), /no X app of its own/);
  assert.deepEqual(none.manager.statuses().items.map(item => [item.builtInAvailable, item.builtInApp]), [[false, false], [false, false]]);
});
