import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { ClientLogin } from '../dist/core/client-login.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

// Sign-in for the owner's other devices. Everything here is synthetic: a temporary library, and a client that is
// only this test making requests.

const TOKEN = 'a'.repeat(43);
const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };
const REDIRECT = 'fninternet://oauth/callback';

async function setup(t, { agent: withAgent = true, onPendingSignIn } = {}) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-login-'))));
  const clock = { now: Date.now() };
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const instance = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, onPendingSignIn, ...(withAgent ? { agent: { service: agent, token: TOKEN } } : {}) });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (instance.listening) await closeWebServer(instance); try { service.close(); } catch { /* Closed already. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const { port } = instance.address();
  /** `from: 'device'` is another device on the tailnet. Otherwise it's the app on this computer, with its token. */
  const call = (path, { method = 'GET', from = 'device', headers = {}, json, form } = {}) => new Promise((resolve, reject) => {
    const body = json !== undefined ? JSON.stringify(json) : form !== undefined ? new URLSearchParams(form).toString() : undefined;
    const request = http.request({ hostname: '127.0.0.1', port, path, method, headers: {
      ...(from === 'device' ? TAILNET : { 'x-fn-internet-agent': TOKEN }),
      ...(json !== undefined ? { 'content-type': 'application/json', 'x-fn-internet': '1' } : {}),
      ...(form !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let parsed; try { parsed = JSON.parse(text); } catch { /* A page. */ } resolve({ status: response.statusCode, headers: response.headers, text, json: parsed }); });
    });
    request.on('error', reject);
    request.end(body);
  });
  return { call, clock, dir, service };
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

const authorizePath = values => `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: 'fn-internet-ios', redirect_uri: REDIRECT, code_challenge_method: 'S256', scope: 'library.read agent agent.approve', state: 'st-1', device_name: 'Synthetic phone', ...values })}`;

/** A device starts a sign-in in its browser, and gets as far as the waiting page. */
async function begin(call, values = {}) {
  const keys = pkce();
  const started = await call(authorizePath({ code_challenge: keys.challenge, ...values }));
  assert.equal(started.status, 302);
  const cookie = started.headers['set-cookie'][0].split(';')[0];
  return { ...keys, cookie, wait: started.headers.location, setCookie: started.headers['set-cookie'][0] };
}

const waiting = async call => (await call('/api/v1/agent/devices/requests', { from: 'here' })).json.items;

/** The whole sign-in, approved on this computer. */
async function signIn(call, { scopes, values } = {}) {
  const flow = await begin(call, values);
  const [request] = await waiting(call);
  const decided = await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: { decision: 'approve', ...(scopes ? { scopes } : {}) } });
  assert.equal(decided.status, 200, decided.text);
  const back = await call(flow.wait, { headers: { cookie: flow.cookie } });
  assert.equal(back.status, 302);
  const returned = new URL(back.headers.location);
  const code = returned.searchParams.get('code');
  const tokens = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: flow.verifier, client_id: 'fn-internet-ios', redirect_uri: REDIRECT } });
  return { flow, code, returned, tokens, request };
}

const bearer = token => ({ authorization: `Bearer ${token}` });

test('the server says where to sign in, at the address the client reached it', async t => {
  const { call } = await setup(t);
  const { status, json } = await call('/.well-known/oauth-authorization-server');
  assert.equal(status, 200);
  assert.equal(json.issuer, `https://${TAIL_HOST}`);
  assert.equal(json.authorization_endpoint, `https://${TAIL_HOST}/oauth/authorize`);
  assert.equal(json.token_endpoint, `https://${TAIL_HOST}/oauth/token`);
  assert.deepEqual(json.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(json.token_endpoint_auth_methods_supported, ['none']);
});

test('a client or redirect address that isn\'t known is never sent anywhere', async t => {
  const { call } = await setup(t);
  const { challenge } = pkce();
  for (const values of [{ client_id: 'someone-else' }, { redirect_uri: 'https://attacker.example/callback' }, { redirect_uri: 'fninternet://oauth/callback/extra' }, { client_id: 'constructor' }]) {
    const answer = await call(authorizePath({ code_challenge: challenge, ...values }));
    assert.equal(answer.status, 400);
    assert.equal(answer.headers.location, undefined);
    assert.match(answer.text, /can&#39;t sign in/);
  }
  assert.deepEqual(await waiting(call), []);
});

test('a program on a computer may come back to any port on that computer, and nowhere else', async t => {
  const { call } = await setup(t);
  const { challenge } = pkce();
  const ok = await call(authorizePath({ client_id: 'fn-internet-cli', redirect_uri: 'http://127.0.0.1:53999/callback', code_challenge: challenge }));
  assert.equal(ok.status, 302);
  assert.match(ok.headers.location, /^\/oauth\/authorize\/wait\?request=/);
  for (const redirect of ['http://localhost:53999/callback', 'http://127.0.0.1.example.com/callback', 'https://127.0.0.1:53999/callback', 'http://user@127.0.0.1:53999/', 'http://127.0.0.1:53999/?next=x']) {
    assert.equal((await call(authorizePath({ client_id: 'fn-internet-cli', redirect_uri: redirect, code_challenge: challenge }))).status, 400, redirect);
  }
});

test('a request without PKCE, or for something that isn\'t a scope, goes back to the client as an error', async t => {
  const { call } = await setup(t);
  const { challenge } = pkce();
  const cases = [
    [{ code_challenge: '' }, 'invalid_request'],
    [{ code_challenge: challenge, code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: challenge, response_type: 'token' }, 'unsupported_response_type'],
    [{ code_challenge: challenge, scope: 'library.read everything' }, 'invalid_scope'],
  ];
  for (const [values, error] of cases) {
    const answer = await call(authorizePath(values));
    assert.equal(answer.status, 302);
    const back = new URL(answer.headers.location);
    assert.equal(`${back.protocol}//${back.host}${back.pathname}`, REDIRECT);
    assert.equal(back.searchParams.get('error'), error);
    assert.equal(back.searchParams.get('state'), 'st-1');
  }
  assert.deepEqual(await waiting(call), []);
});

test('a device signs in when it is approved on this computer, and then reaches the agent', async t => {
  const { call, dir } = await setup(t);
  const flow = await begin(call, { device_name: 'Phone <script>alert(1)</script>' });
  assert.match(flow.setCookie, /HttpOnly/);
  assert.match(flow.setCookie, /SameSite=Lax/);
  assert.match(flow.setCookie, /Secure/);

  const page = await call(flow.wait, { headers: { cookie: flow.cookie } });
  assert.equal(page.status, 200);
  assert.match(page.text, /http-equiv="refresh"/);
  assert.match(page.text, /Choose Review/);
  assert.match(page.text, /Review Device Sign-in/);
  assert.doesNotMatch(page.text, /go to Settings/i);
  assert.doesNotMatch(page.text, /<script/);
  const [request] = await waiting(call);
  assert.ok(page.text.includes(request.checkCode));
  assert.match(request.checkCode, /^[A-Z]{4}$/);
  assert.equal(request.name, 'Phone <script>alert(1)</script>');
  assert.equal(request.client, 'fn internet for iPhone and iPad');
  assert.deepEqual(request.scopes.map(scope => scope.id), ['library.read', 'agent', 'agent.approve']);

  // Another device can't see what's waiting, or answer it, whatever it holds.
  assert.equal((await call('/api/v1/agent/devices/requests')).status, 401);
  assert.equal((await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', json: { decision: 'approve' } })).status, 401);
  assert.equal((await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', json: { decision: 'approve' }, headers: { 'x-fn-internet-agent': TOKEN } })).status, 401);

  // Nor does another browser get the code, with the page's address alone.
  assert.equal((await call(flow.wait)).status, 410);
  assert.equal((await call(flow.wait, { headers: { cookie: 'fn_login=guess' } })).status, 410);

  assert.equal((await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: { decision: 'approve', name: 'My phone' } })).status, 200);
  assert.deepEqual(await waiting(call), []);
  const back = await call(flow.wait, { headers: { cookie: flow.cookie } });
  assert.equal(back.status, 302);
  const returned = new URL(back.headers.location);
  assert.equal(returned.searchParams.get('state'), 'st-1');
  const code = returned.searchParams.get('code');
  assert.ok(code.length >= 43);

  const tokens = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: flow.verifier, client_id: 'fn-internet-ios', redirect_uri: REDIRECT } });
  assert.equal(tokens.status, 200, tokens.text);
  assert.equal(tokens.headers['cache-control'], 'no-store');
  assert.equal(tokens.json.token_type, 'Bearer');
  assert.equal(tokens.json.expires_in, 3600);
  assert.equal(tokens.json.scope, 'library.read agent agent.approve');
  assert.match(tokens.json.access_token, /^fna_/);
  assert.match(tokens.json.refresh_token, /^fnr_/);

  const status = await call('/api/v1/agent/status', { headers: bearer(tokens.json.access_token) });
  assert.equal(status.json.available, true);
  assert.equal(status.json.device.name, 'My phone');
  assert.equal(status.json.device.canApprove, true);
  assert.deepEqual(status.json.device.scopes, ['library.read', 'agent', 'agent.approve']);
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 200);
  // Signing in doesn't make a device this computer, so it can't approve the next one.
  assert.equal((await call('/api/v1/agent/devices', { headers: bearer(tokens.json.access_token) })).status, 403);
  assert.equal((await call('/api/v1/agent/devices/requests', { headers: bearer(tokens.json.access_token) })).status, 403);
  // A refresh token is not an access token.
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.refresh_token) })).status, 401);

  const listed = (await call('/api/v1/agent/devices', { from: 'here' })).json.items;
  assert.equal(listed.length, 1);
  assert.equal(JSON.stringify(listed).includes('Hash'), false);
  // Only hashes are kept.
  const kept = readdirSync(join(dir, 'credentials')).map(file => readFileSync(join(dir, 'credentials', file), 'utf8')).join('\n');
  for (const secret of [tokens.json.access_token, tokens.json.refresh_token, code]) assert.equal(kept.includes(secret), false);
});

test('a code works once, and only with the secret its sign-in started with', async t => {
  const { call } = await setup(t);
  const flow = await begin(call);
  const [request] = await waiting(call);
  await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: { decision: 'approve' } });
  const code = new URL((await call(flow.wait, { headers: { cookie: flow.cookie } })).headers.location).searchParams.get('code');
  const wrong = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: pkce().verifier, client_id: 'fn-internet-ios', redirect_uri: REDIRECT } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json.error, 'invalid_grant');
  // The right secret is too late: a wrong guess used the code up.
  const late = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: flow.verifier, client_id: 'fn-internet-ios', redirect_uri: REDIRECT } });
  assert.equal(late.json.error, 'invalid_grant');
  assert.equal((await call('/api/v1/agent/devices', { from: 'here' })).json.items.length, 0);
});

test('a code used twice signs out the device it signed in', async t => {
  const { call } = await setup(t);
  const { flow, code, tokens } = await signIn(call);
  assert.equal(tokens.status, 200);
  const again = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: flow.verifier, client_id: 'fn-internet-ios', redirect_uri: REDIRECT } });
  assert.equal(again.json.error, 'invalid_grant');
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 401);
  assert.equal((await call('/api/v1/agent/devices', { from: 'here' })).json.items.length, 0);
});

test('the token route refuses anything but a form, another client, or a field sent twice', async t => {
  const { call } = await setup(t);
  const flow = await begin(call);
  const [request] = await waiting(call);
  await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: { decision: 'approve' } });
  const code = new URL((await call(flow.wait, { headers: { cookie: flow.cookie } })).headers.location).searchParams.get('code');
  assert.equal((await call('/oauth/token', { method: 'POST', json: { grant_type: 'authorization_code', code } })).status, 415);
  assert.equal((await call('/oauth/token')).status, 405);
  assert.equal((await call('/oauth/token', { method: 'POST', form: { grant_type: 'password' } })).json.error, 'unsupported_grant_type');
  const twice = await call('/oauth/token', { method: 'POST', form: `grant_type=authorization_code&grant_type=refresh_token&code=${code}` });
  assert.deepEqual([twice.status, twice.json.error], [400, 'invalid_request']);
  const other = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: flow.verifier, client_id: 'fn-internet-android', redirect_uri: REDIRECT } });
  assert.equal(other.json.error, 'invalid_grant');
});

test('refreshing replaces both tokens, and an old refresh token signs the device out', async t => {
  const { call } = await setup(t);
  const { tokens } = await signIn(call);
  const first = tokens.json;
  const next = await call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: 'fn-internet-ios' } });
  assert.equal(next.status, 200, next.text);
  assert.notEqual(next.json.access_token, first.access_token);
  assert.notEqual(next.json.refresh_token, first.refresh_token);
  assert.equal(next.json.scope, first.scope);
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(first.access_token) })).status, 401);
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(next.json.access_token) })).status, 200);
  // Still one device, not two.
  assert.equal((await call('/api/v1/agent/devices', { from: 'here' })).json.items.length, 1);

  const replay = await call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: first.refresh_token } });
  assert.equal(replay.json.error, 'invalid_grant');
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(next.json.access_token) })).status, 401);
  assert.equal((await call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: next.json.refresh_token } })).json.error, 'invalid_grant');
  assert.equal((await call('/api/v1/agent/devices', { from: 'here' })).json.items.length, 0);
});

test('a refresh whose answer was lost can be asked again for a minute, until the new tokens are used', async t => {
  const { call, clock } = await setup(t);
  const devices = async () => (await call('/api/v1/agent/devices', { from: 'here' })).json.items.length;
  const refresh = (token, extra = {}) => call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: token, ...extra } });
  const { tokens } = await signIn(call);
  const first = tokens.json;
  const lost = await refresh(first.refresh_token);
  assert.equal(lost.status, 200);
  clock.now += 30_000;
  // The phone never saw that answer, so it asks again with what it has.
  const again = await refresh(first.refresh_token);
  assert.equal(again.status, 200, again.text);
  assert.notEqual(again.json.refresh_token, lost.json.refresh_token);
  assert.equal(again.json.scope, first.scope);
  // What it never received stops working, without signing it out.
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(lost.json.access_token) })).status, 401);
  assert.equal((await refresh(lost.json.refresh_token)).json.error, 'invalid_grant');
  assert.equal(await devices(), 1);
  // Once it uses what it was given, the old token coming back means someone else has it.
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(again.json.access_token) })).status, 200);
  assert.equal((await refresh(first.refresh_token)).json.error, 'invalid_grant');
  assert.equal(await devices(), 0);
});

test('the minute runs from the first swap, and another client asking for it signs the device out', async t => {
  const { call, clock } = await setup(t);
  const devices = async () => (await call('/api/v1/agent/devices', { from: 'here' })).json.items.length;
  const refresh = (token, extra = {}) => call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: token, ...extra } });

  const { tokens } = await signIn(call);
  assert.equal((await refresh(tokens.json.refresh_token)).status, 200);
  clock.now += 40_000;
  assert.equal((await refresh(tokens.json.refresh_token)).status, 200);
  clock.now += 25_000;
  assert.equal((await refresh(tokens.json.refresh_token)).json.error, 'invalid_grant', 'asking again doesn\'t stretch it');
  assert.equal(await devices(), 0);

  const other = await signIn(call);
  assert.equal((await refresh(other.tokens.json.refresh_token)).status, 200);
  assert.equal((await refresh(other.tokens.json.refresh_token, { client_id: 'fn-internet-android' })).json.error, 'invalid_grant');
  assert.equal(await devices(), 0);
});

test('an access token lasts an hour, and a device unused for 90 days signs in again', async t => {
  const { call, clock } = await setup(t);
  const { tokens } = await signIn(call);
  clock.now += 59 * 60_000;
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 200);
  clock.now += 2 * 60_000;
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 401);
  clock.now += 89 * 86_400_000;
  const next = await call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: tokens.json.refresh_token } });
  assert.equal(next.status, 200);
  clock.now += 91 * 86_400_000;
  assert.equal((await call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: next.json.refresh_token } })).json.error, 'invalid_grant');
  assert.equal((await call('/api/v1/agent/devices', { from: 'here' })).json.items.length, 0);
});

test('the person approving can allow less than was asked for, and never more', async t => {
  const { call } = await setup(t);
  const { tokens } = await signIn(call, { scopes: ['library.read'] });
  assert.equal(tokens.json.scope, 'library.read');
  // Not allowed the agent, so its token doesn't reach it.
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 403);
  const [device] = (await call('/api/v1/agent/devices', { from: 'here' })).json.items;
  assert.equal(device.canApprove, false);
  // Nor can it be given approval later without chats.
  assert.equal((await call(`/api/v1/agent/devices/${device.id}`, { method: 'PATCH', from: 'here', json: { canApprove: true } })).status, 409);

  const asked = await begin(call, { scope: 'library.read agent' });
  const [request] = await waiting(call);
  const decide = body => call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: body });
  assert.equal((await decide({ decision: 'approve', scopes: ['library.write'] })).status, 400);
  assert.equal((await decide({ decision: 'approve', scopes: [] })).status, 400);
  assert.equal((await decide({ decision: 'approve', scopes: ['everything'] })).status, 400);
  assert.equal((await decide({ decision: 'approve', scopes: ['library.read', 'agent', 'agent.approve'] })).status, 200);
  const code = new URL((await call(asked.wait, { headers: { cookie: asked.cookie } })).headers.location).searchParams.get('code');
  const granted = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: asked.verifier, client_id: 'fn-internet-ios', redirect_uri: REDIRECT } });
  assert.equal(granted.json.scope, 'library.read agent');
});

test('approving cards needs chats, and turning approval off on this computer takes the scope away', async t => {
  const { call } = await setup(t);
  await begin(call);
  const [request] = await waiting(call);
  assert.equal((await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: { decision: 'approve', scopes: ['library.read', 'agent.approve'] } })).status, 400);
  const { tokens } = await signIn(call);
  const [device] = (await call('/api/v1/agent/devices', { from: 'here' })).json.items;
  assert.equal(device.canApprove, true);
  const changed = await call(`/api/v1/agent/devices/${device.id}`, { method: 'PATCH', from: 'here', json: { canApprove: false } });
  assert.deepEqual(changed.json.scopes, ['library.read', 'agent']);
  assert.equal((await call('/api/v1/agent/status', { headers: bearer(tokens.json.access_token) })).json.device.canApprove, false);
});

test('declining sends the device back with an error, and nothing is signed in', async t => {
  const { call } = await setup(t);
  const flow = await begin(call);
  const [request] = await waiting(call);
  assert.equal((await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: { decision: 'decline' } })).json.status, 'declined');
  const back = await call(flow.wait, { headers: { cookie: flow.cookie } });
  assert.equal(back.status, 302);
  assert.equal(new URL(back.headers.location).searchParams.get('error'), 'access_denied');
  assert.equal(new URL(back.headers.location).searchParams.get('code'), null);
  assert.equal((await call(`/api/v1/agent/devices/requests/${request.id}`, { method: 'POST', from: 'here', json: { decision: 'approve' } })).status, 404);
  assert.equal((await call('/api/v1/agent/devices', { from: 'here' })).json.items.length, 0);
});

test('one sign-in waits at a time, and a newer one takes its place', async t => {
  const { call } = await setup(t);
  const first = await begin(call, { device_name: 'First' });
  const second = await begin(call, { device_name: 'Second' });
  const items = await waiting(call);
  assert.deepEqual(items.map(item => item.name), ['Second']);
  assert.equal((await call(first.wait, { headers: { cookie: first.cookie } })).status, 410);
  assert.equal((await call(second.wait, { headers: { cookie: second.cookie } })).status, 200);
});

test('the desktop menu follows the waiting ID through replacement, decline and unattended expiry', async t => {
  const seen = [];
  const { call } = await setup(t, { onPendingSignIn: id => seen.push(id) });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  await begin(call);
  const [first] = await waiting(call);
  t.mock.timers.tick(60_000);
  await begin(call);
  const [second] = await waiting(call);
  t.mock.timers.tick(240_000);
  assert.deepEqual(seen, [first.id, second.id]);
  const decline = id => call(`/api/v1/agent/devices/requests/${id}`, { method: 'POST', from: 'here', json: { decision: 'decline' } });
  assert.equal((await decline(first.id)).status, 404);
  assert.equal((await decline(second.id)).status, 200);
  await begin(call);
  const [third] = await waiting(call);
  t.mock.timers.tick(300_000);
  assert.deepEqual(seen, [first.id, second.id, null, third.id, null]);
  assert.deepEqual(await waiting(call), []);
  t.mock.timers.reset();
});

test('a sign-in replaced while approval waits for the credential store cannot be approved', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const login = new ClientLogin(() => ({ ready: () => promise }), Date.now);
  const params = new URL(authorizePath({ code_challenge: pkce().challenge }), 'https://test.example').searchParams;
  const first = login.begin(params, 'this computer');
  const approval = login.decide(first.id, { decision: 'approve' });
  const second = login.begin(params, 'this computer');
  resolve();
  await assert.rejects(approval, { status: 404 });
  assert.deepEqual(login.waiting().items.map(item => item.id), [second.id]);
});

test('a device signs itself out, and the answer says nothing about whether a token was real', async t => {
  const { call } = await setup(t);
  const { tokens } = await signIn(call);
  const unknown = await call('/oauth/revoke', { method: 'POST', form: { token: 'fnr_not-a-token' } });
  assert.equal(unknown.status, 200);
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 200);
  const real = await call('/oauth/revoke', { method: 'POST', form: { token: tokens.json.refresh_token } });
  assert.deepEqual([real.status, real.text], [unknown.status, unknown.text]);
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 401);
  assert.equal((await call('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: tokens.json.refresh_token } })).json.error, 'invalid_grant');
});

test('a paired device still works beside one that signed in, and removing either is separate', async t => {
  const { call } = await setup(t);
  const { json: { code } } = await call('/api/v1/agent/devices/pairing', { method: 'POST', from: 'here', json: {} });
  const paired = await call('/api/v1/agent/devices/pair', { method: 'POST', json: { code, name: 'Paired' } });
  assert.equal(paired.status, 201);
  assert.equal(paired.json.device.scopes, null);
  const { tokens } = await signIn(call);
  const items = (await call('/api/v1/agent/devices', { from: 'here' })).json.items;
  assert.deepEqual(items.map(item => item.scopes === null), [true, false]);
  await call(`/api/v1/agent/devices/${items[1].id}`, { method: 'DELETE', from: 'here', headers: { 'x-fn-internet': '1' } });
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(tokens.json.access_token) })).status, 401);
  assert.equal((await call('/api/v1/agent/chats', { headers: { 'x-fn-internet-agent': paired.json.token } })).status, 200);
  // A pairing token isn't a bearer token.
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(paired.json.token) })).status, 401);
});

test('with no app to approve in, nobody can start a sign-in', async t => {
  const { call } = await setup(t, { agent: false });
  const answer = await call(authorizePath({ code_challenge: pkce().challenge }));
  assert.equal(answer.status, 403);
  assert.equal(answer.headers.location, undefined);
});

test('the iPhone reader can ask to change the library, and is held to what was allowed', async t => {
  const { call } = await setup(t);
  const asked = { scope: 'library.read library.write' };
  // What the sheet on this computer shows: both, in words, for the person to choose from.
  await begin(call, asked);
  const [request] = await waiting(call);
  assert.equal(request.client, 'fn internet for iPhone and iPad');
  assert.deepEqual(request.scopes.map(scope => scope.id), ['library.read', 'library.write']);
  assert.ok(request.scopes.every(scope => scope.words.length > 0));

  const change = token => call('/api/v1/items/missing', { method: 'PATCH', headers: { ...bearer(token), 'idempotency-key': 'change-1' }, json: { read: true } });
  // Allowed reading alone: it reads, and a change is refused by a code the reader acts on.
  const reader = await signIn(call, { scopes: ['library.read'], values: asked });
  assert.equal(reader.tokens.json.scope, 'library.read');
  assert.equal((await call('/api/v1/items', { headers: bearer(reader.tokens.json.access_token) })).status, 200);
  const refused = await change(reader.tokens.json.access_token);
  assert.equal(refused.status, 403);
  assert.equal(refused.json.code, 'scope_missing');

  // Allowed both: the change reaches the route, which has no such item here.
  const writer = await signIn(call, { values: asked });
  assert.equal(writer.tokens.json.scope, 'library.read library.write');
  const reached = await change(writer.tokens.json.access_token);
  assert.equal(reached.status, 404);
  assert.equal(reached.json.code, 'not_found');
  // It was never asked for the agent, so it can't reach it.
  assert.equal((await call('/api/v1/agent/chats', { headers: bearer(writer.tokens.json.access_token) })).status, 403);
});

test('Android Custom Tabs top-level cross-site navigation can open OAuth sign-in, while cross-site fetches are still refused', async t => {
  const { call } = await setup(t);
  const { challenge } = pkce();
  const path = authorizePath({ client_id: 'fn-internet-android', code_challenge: challenge, device_name: 'Pixel' });
  const nav = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };

  const start = await call(path, { headers: nav });
  assert.equal(start.status, 302);
  assert.match(start.headers.location, /^\/oauth\/authorize\/wait\?request=/);
  const cookie = String(Array.isArray(start.headers['set-cookie']) ? start.headers['set-cookie'][0] : start.headers['set-cookie']).split(';')[0];

  const wait = await call(start.headers.location, { headers: { ...nav, cookie } });
  assert.equal(wait.status, 200);
  assert.match(wait.text, /Approve this device on your computer/);

  const cors = await call(path, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } });
  assert.equal(cors.status, 403);
  assert.equal(cors.json.code, 'origin_refused');

  const iframe = await call(path, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' } });
  assert.equal(iframe.status, 403);
  assert.equal(iframe.json.code, 'origin_refused');

  const post = await call(path, { method: 'POST', headers: nav });
  assert.equal(post.status, 403);
  assert.equal(post.json.code, 'origin_refused');

  const head = await call(path, { method: 'HEAD', headers: nav });
  assert.equal(head.status, 403);

  const tokenNav = await call('/oauth/token', { headers: nav });
  assert.equal(tokenNav.status, 403);
  assert.equal(tokenNav.json.code, 'origin_refused');

  const typoNav = await call('/oauth/authorizeX', { headers: nav });
  assert.equal(typoNav.status, 403);
  assert.equal(typoNav.json.code, 'origin_refused');
});
