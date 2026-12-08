import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { createXConnector } from '../dist/connectors/x.js';
import { createYoutubeConnector } from '../dist/connectors/youtube.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

const channel = 'UC0123456789012345678901';
const secondChannel = 'UC1123456789012345678901';
const tailHost = 'fixture.example.ts.net:8444';
const client = { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret' };
async function fixture(t, extra = {}) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-account-web-')));
  const calls = [];
  const tokenCalls = [];
  const api = async (value, options) => {
    const url = new URL(value); calls.push({ url, options });
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'owner', name: 'Owner' } };
    if (url.pathname.endsWith('/following')) return { data: [{ id: '456', username: 'creator', name: 'Creator' }, { id: '789', username: 'newcreator', name: 'New creator' }], meta: { next_token: 'another-page' } };
    if (url.pathname.includes('/by/username/')) return { data: { id: '456' } };
    if (url.pathname.endsWith('/tweets')) return { data: [{ id: '987', text: 'A real fixture post' }] };
    if (url.pathname.endsWith('/subscriptions')) return { items: [channel, secondChannel].map(id => ({ snippet: { title: id, resourceId: { channelId: id } } })) };
    if (url.searchParams.has('mine')) return { items: [{ id: channel, snippet: { title: 'My channel' } }] };
    if (url.pathname.endsWith('/channels')) return { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU0123456789012345678901' } } }] };
    return { items: [{ snippet: { title: 'A video' }, contentDetails: { videoId: '12345678901' } }] };
  };
  const service = new InternetService(dir, [createXConnector(api), createYoutubeConnector(undefined, api)], {
    apiFetcher: api,
    builtInApps: {},
    ...extra,
    tokenFetcher: async provider => {
      tokenCalls.push(provider);
      return { token_type: 'bearer', access_token: `secret-${provider}-access`, refresh_token: `secret-${provider}-refresh`, expires_in: 3600,
        scope: provider === 'x' ? 'tweet.read users.read follows.read offline.access' : 'https://www.googleapis.com/auth/youtube.readonly' };
    },
  });
  const server = createWebServer(service, { tailscaleOrigin: `https://${tailHost}` });
  // These calls come in at the tailnet address, so they're a device the owner signed in. The two steps a browser
  // makes carry no token, as a browser's wouldn't.
  const device = await otherDevice(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await closeWebServer(server); service.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = (path, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method,
      headers: { Host: tailHost, ...(body ? { 'Content-Type': 'application/json', 'X-Fn-Internet': '1' } : {}), ...(/\/(?:begin|callback)(?:\?|$)/.test(path) ? {} : device), ...headers } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk)); response.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let data; try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
        resolve({ status: response.statusCode, headers: response.headers, text, data });
      });
    });
    request.on('error', reject); request.end(body ? JSON.stringify(body) : undefined);
  });
  const authorize = async provider => {
    assert.equal((await call(`/api/v1/accounts/${provider}/client`, { method: 'PUT', body: client })).status, 200);
    const response = await call(`/api/v1/accounts/${provider}/authorize`, { method: 'POST', body: {} });
    assert.equal(response.status, 200);
    const authorizationUrl = new URL(response.data.authorizationUrl);
    const cookie = response.headers['set-cookie'][0].split(';')[0];
    return { response, authorizationUrl, cookie, path: `/api/v1/accounts/${provider}/callback?state=${authorizationUrl.searchParams.get('state')}&code=fixture-code` };
  };
  return { service, calls, tokenCalls, call, authorize, port: server.address().port };
}
const navigation = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };

test('Google callback accepts its exact issuer and rejects mismatched or duplicate issuers before token exchange', async t => {
  const { call, authorize, tokenCalls } = await fixture(t);
  const auth = await authorize('youtube');
  const headers = { ...navigation, Cookie: auth.cookie };
  for (const issuer of ['https://attacker.example', 'https://accounts.google.com/', 'http://accounts.google.com', '']) {
    const rejected = await call(`${auth.path}&iss=${encodeURIComponent(issuer)}`, { headers });
    assert.equal(rejected.status, 400);
    assert.equal(tokenCalls.length, 0);
  }
  const issuer = encodeURIComponent('https://accounts.google.com');
  assert.equal((await call(`${auth.path}&iss=${issuer}&iss=${issuer}`, { headers })).status, 400);
  assert.equal(tokenCalls.length, 0);
  const accepted = await call(`${auth.path}&iss=${issuer}`, { headers });
  assert.equal(accepted.status, 200);
  assert.match(accepted.text, /YouTube is connected/);
  assert.deepEqual(tokenCalls, ['youtube']);
  const x = await authorize('x');
  assert.equal((await call(`${x.path}&iss=${issuer}`, { headers: { ...navigation, Cookie: x.cookie } })).status, 400);
  assert.deepEqual(tokenCalls, ['youtube'], 'an issuer from another provider cannot trigger an X token exchange');
});

test('account callback requires browser binding, permits provider navigation and never reflects secrets', async t => {
  const { call, authorize } = await fixture(t);
  const status = await call('/api/v1/accounts');
  assert.equal(status.data.items[0].redirectUri, `https://${tailHost}/api/v1/accounts/x/callback`);
  assert.equal((await call('/api/v1/accounts/x/authorize', { method: 'POST', body: {} })).status, 400);
  const auth = await authorize('x');
  const cookie = auth.response.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly; SameSite=Lax; Secure/);
  assert.equal(auth.authorizationUrl.searchParams.get('redirect_uri'), status.data.items[0].redirectUri);
  assert.equal((await call(auth.path, { headers: navigation })).status, 403);
  assert.equal((await call(auth.path, { headers: { ...navigation, Cookie: `${auth.cookie}; ${auth.cookie}` } })).status, 403);
  assert.equal((await call('/api/v1/accounts', { headers: navigation })).status, 403);
  const completed = await call(auth.path, { headers: { ...navigation, Cookie: auth.cookie } });
  assert.equal(completed.status, 200);
  assert.match(completed.text, /X is connected/);
  assert.ok(!completed.text.includes('fixture-code') && !completed.text.includes('state'), 'the result page reflects nothing from the callback');
  assert.match(completed.headers['set-cookie'][0], /Max-Age=0/);
  const replay = await call(auth.path, { headers: { ...navigation, Cookie: auth.cookie } });
  assert.equal(replay.status, 400);
  assert.match(replay.text, /X did not connect/);
  const connected = await call('/api/v1/accounts');
  assert.equal(connected.data.items[0].connected, true);
  assert.ok(!connected.text.includes('secret-') && !connected.text.includes(client.clientSecret));
  assert.equal((await call('/api/v1/accounts/x/client')).status, 405);
  assert.equal((await call('/api/v1/credentials/account-x')).status, 405);
});

test('account imports are idempotent, preserve preferences and reading state, and pause new paid X sources', async t => {
  const { service, call, authorize, calls, port } = await fixture(t);
  // X charges for this, so it stays on this computer.
  const here = { Host: `127.0.0.1:${port}` };
  const original = service.sourceAdd({ connectorId: 'x', name: 'My custom name', config: { username: 'Creator', limit: 5 }, weight: 4 });
  for (const provider of ['x', 'youtube']) {
    const auth = await authorize(provider);
    await call(auth.path, { headers: { ...navigation, Cookie: auth.cookie } });
  }
  const imported = await call('/api/v1/accounts/x/import', { method: 'POST', body: {}, headers: here });
  assert.deepEqual(imported.data, { added: 1, existing: 1, total: 2, nextCursor: 'another-page', paused: 1 });
  const rows = service.sourceList().items;
  assert.equal(rows.find(source => source.id === original.id).weight, 4);
  assert.equal(rows.find(source => source.id === original.id).name, 'My custom name');
  assert.equal(rows.find(source => source.config.username === 'newcreator').enabled, false);
  assert.equal((await service.sync(original.id))[0].status, 'ok', 'account OAuth can replace an absent legacy bearer token');
  const item = service.itemList().items[0]; service.itemUpdate(item.id, { read: true, saved: true });
  assert.equal((await call('/api/v1/accounts/x/import', { method: 'POST', body: { cursor: 'another-page' }, headers: here })).data.added, 0);
  assert.ok(service.itemList().items[0].read && service.itemList().items[0].saved);
  const followingRequest = calls.filter(call => call.url.pathname.endsWith('/following')).at(-1);
  assert.equal(followingRequest.url.searchParams.get('pagination_token'), 'another-page');
  const videos = await call('/api/v1/accounts/youtube/import', { method: 'POST', body: {} });
  assert.equal(videos.data.added, 2); assert.equal(videos.data.paused, 0);
  const youtube = service.sourceList().items.find(source => source.connectorId === 'youtube');
  assert.equal(youtube.enabled, true);
  assert.equal((await service.sync(youtube.id))[0].status, 'ok');
  assert.equal(service.credentialStatus().items.every(credential => !credential.configured), true);
});

test('a one-use launch link binds consent to the system browser that opens it', async t => {
  const { call, authorize, tokenCalls } = await fixture(t);
  const auth = await authorize('x');
  const launch = new URL(auth.response.data.launchUrl);
  assert.equal(launch.origin, `https://${tailHost}`);
  const begin = `${launch.pathname}${launch.search}`;
  assert.equal((await call(begin.replace('/x/', '/youtube/'))).status, 403, 'a ticket belongs to one provider');
  const second = await authorize('x');
  const secondBegin = new URL(second.response.data.launchUrl);
  assert.equal((await call(`${secondBegin.pathname}?ticket=not-a-ticket`)).status, 403);
  const opened = await call(`${secondBegin.pathname}${secondBegin.search}`);
  assert.equal(opened.status, 303);
  assert.equal(opened.headers.location, second.response.data.authorizationUrl);
  const cookie = opened.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly; SameSite=Lax; Secure/);
  assert.equal((await call(`${secondBegin.pathname}${secondBegin.search}`)).status, 403, 'a ticket opens once');
  const completed = await call(second.path, { headers: { ...navigation, Cookie: cookie.split(';')[0] } });
  assert.equal(completed.status, 200);
  assert.deepEqual(tokenCalls, ['x']);
});

test('fn internet\'s own app signs in on this computer, and comes back to its address', async t => {
  const { call, port, service, tokenCalls } = await fixture(t, { builtInApps: { x: { clientId: 'built-in-client-id', owners: ['123'] } } });
  const here = { Host: `127.0.0.1:${port}` };
  const expected = `http://127.0.0.1:${port}/api/v1/accounts/x/callback`;
  const listed = await call('/api/v1/accounts', { headers: here });
  const x = listed.data.items.find(item => item.provider === 'x');
  assert.deepEqual([x.builtInAvailable, x.builtInApp, x.redirectUri], [true, true, expected], 'even with tailnet sharing on, because that name can\'t be registered');
  assert.equal(listed.data.items.find(item => item.provider === 'youtube').redirectUri, `https://${tailHost}/api/v1/accounts/youtube/callback`, 'anything else is unchanged');

  // From another device it refuses, before anything is written.
  const remote = await call('/api/v1/accounts/x/authorize', { method: 'POST', body: {} });
  assert.equal(remote.status, 403);
  assert.match(remote.data.error, /computer running fn internet/);
  assert.equal((await call('/api/v1/accounts/x/authorize', { method: 'POST', body: {}, headers: { ...here, 'x-forwarded-for': '100.64.0.1' } })).status, 403);

  const started = await call('/api/v1/accounts/x/authorize', { method: 'POST', body: {}, headers: here });
  assert.equal(started.status, 200);
  const consent = new URL(started.data.authorizationUrl);
  assert.equal(consent.searchParams.get('client_id'), 'built-in-client-id');
  assert.equal(consent.searchParams.get('redirect_uri'), expected);
  assert.ok(started.data.launchUrl.startsWith(`http://127.0.0.1:${port}/`));
  assert.ok(!started.headers['set-cookie'][0].includes('Secure'), 'this address is plain http, and a Secure cookie would never come back');
  const cookie = started.headers['set-cookie'][0].split(';')[0];
  const back = await call(`/api/v1/accounts/x/callback?state=${consent.searchParams.get('state')}&code=fixture-code`, { headers: { ...here, ...navigation, Cookie: cookie } });
  assert.equal(back.status, 200);
  assert.deepEqual(tokenCalls, ['x']);
  assert.equal(service.accountStatus().items[0].connected, true);

  // Someone's own app is a separate choice, and going back to this one stays on this computer.
  assert.equal((await call('/api/v1/accounts/x/client', { method: 'PUT', body: client, headers: here })).data.builtInApp, false);
  assert.equal((await call('/api/v1/accounts', { headers: here })).data.items[0].redirectUri, `https://${tailHost}/api/v1/accounts/x/callback`);
  assert.equal((await call('/api/v1/accounts/x/built-in', { method: 'POST', body: {} })).status, 403);
  const reset = await call('/api/v1/accounts/x/built-in', { method: 'POST', body: {}, headers: here });
  assert.deepEqual([reset.status, reset.data.builtInApp, reset.data.connected], [200, true, false]);
  assert.equal((await call('/api/v1/accounts/youtube/built-in', { method: 'POST', body: {}, headers: here })).status, 400, 'there is only one for X');
});
