import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { ClientLogin, QR_GRANT_TYPE, QR_TICKET_MS } from '../dist/core/client-login.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

const TOKEN = 'b'.repeat(43);
const TAIL_HOST = 'studio.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.9' };

async function setup(t, { tailscaleUser } = {}) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-remote-'))));
  const clock = { now: Date.now() };
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const instance = createWebServer(service, {
    tailscaleOrigin: `https://${TAIL_HOST}`,
    tailscaleUser,
    agent: { service: agent, token: TOKEN },
  });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    if (instance.listening) await closeWebServer(instance);
    try { service.close(); } catch { /* Closed already. */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { port } = instance.address();
  const call = (path, { method = 'GET', from = 'device', headers = {}, json, form } = {}) => new Promise((resolve, reject) => {
    const body = json !== undefined ? JSON.stringify(json) : form !== undefined ? new URLSearchParams(form).toString() : undefined;
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        ...(from === 'device' ? TAILNET : { 'x-fn-internet-agent': TOKEN }),
        ...(json !== undefined ? { 'content-type': 'application/json', 'x-fn-internet': '1' } : {}),
        ...(method === 'DELETE' ? { 'x-fn-internet': '1' } : {}),
        ...(form !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...headers,
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let parsed;
        try { parsed = JSON.parse(text); } catch { /* Non-JSON reply. */ }
        resolve({ status: response.statusCode, headers: response.headers, text, json: parsed });
      });
    });
    request.on('error', reject);
    request.end(body);
  });
  return { call, clock, service };
}

test('server identity reports startedAt and tailscaleUserLocked, and metadata advertises qr-pair', async t => {
  const unlocked = await setup(t);
  const info = await unlocked.call('/api/v1/server', { from: 'here' });
  assert.equal(info.status, 200);
  assert.match(info.json.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(info.json.tailscaleUserLocked, false);

  const meta = await unlocked.call('/.well-known/oauth-authorization-server');
  assert.equal(meta.status, 200);
  assert.ok(meta.json.grant_types_supported.includes(QR_GRANT_TYPE));

  const locked = await setup(t, { tailscaleUser: 'owner@example.org' });
  const lockedInfo = await locked.call('/api/v1/server', { from: 'here' });
  assert.equal(lockedInfo.status, 200);
  assert.equal(lockedInfo.json.tailscaleUserLocked, true);
});

test('QR pairing creates a single-use ticket, narrows scopes, and revokes on replay', async t => {
  const { call } = await setup(t);

  // Remote devices cannot start or cancel QR pairing (no token -> 401).
  const denied = await call('/api/v1/agent/devices/qr-login', { method: 'POST', from: 'device', json: { scopes: ['library.read'] } });
  assert.equal(denied.status, 401);

  // Host starts QR pairing with read-only scope.
  const started = await call('/api/v1/agent/devices/qr-login', { method: 'POST', from: 'here', json: { scopes: ['library.read'] } });
  assert.equal(started.status, 201, started.text);
  assert.ok(typeof started.json.ticket === 'string' && started.json.ticket.length >= 32);
  assert.deepEqual(started.json.scopes, ['library.read']);

  // Device listing exposes active QR status without leaking the secret ticket.
  const listBefore = await call('/api/v1/agent/devices', { from: 'here' });
  assert.equal(listBefore.status, 200);
  assert.deepEqual(listBefore.json.qrLogin?.scopes, ['library.read']);
  assert.equal('ticket' in (listBefore.json.qrLogin ?? {}), false);

  // Unknown client ID fails without consuming the ticket.
  const badClient = await call('/oauth/token', {
    method: 'POST',
    form: { grant_type: QR_GRANT_TYPE, client_id: 'unknown-app', ticket: started.json.ticket },
  });
  assert.equal(badClient.status, 400);
  assert.equal(badClient.json.error, 'invalid_client');

  // iPhone claims the ticket asking for read+write, and receives narrowed read-only scope.
  const claimed = await call('/oauth/token', {
    method: 'POST',
    form: {
      grant_type: QR_GRANT_TYPE,
      client_id: 'fn-internet-ios',
      ticket: started.json.ticket,
      scope: 'library.read library.write',
      device_name: 'fn internet on iPhone',
    },
  });
  assert.equal(claimed.status, 200, claimed.text);
  assert.equal(claimed.json.token_type, 'Bearer');
  assert.equal(claimed.json.scope, 'library.read');
  assert.match(claimed.json.access_token, /^fna_/);
  assert.match(claimed.json.refresh_token, /^fnr_/);

  // Active QR login clears after claim.
  const listAfter = await call('/api/v1/agent/devices', { from: 'here' });
  assert.equal(listAfter.json.qrLogin, null);
  assert.equal(listAfter.json.items.length, 1);
  assert.equal(listAfter.json.items[0].name, 'fn internet on iPhone');

  // Access token can read library items.
  const readOk = await call('/api/v1/items', { headers: { authorization: `Bearer ${claimed.json.access_token}` } });
  assert.equal(readOk.status, 200);

  // Replaying the QR ticket fails AND revokes the device created by the first claim.
  const replay = await call('/oauth/token', {
    method: 'POST',
    form: { grant_type: QR_GRANT_TYPE, client_id: 'fn-internet-ios', ticket: started.json.ticket },
  });
  assert.equal(replay.status, 400);
  assert.equal(replay.json.error, 'invalid_grant');

  const revokedRead = await call('/api/v1/items', { headers: { authorization: `Bearer ${claimed.json.access_token}` } });
  assert.equal(revokedRead.status, 401);
});

test('QR pairing ticket can be cancelled or expires after its window', async t => {
  const { call, clock, service } = await setup(t);

  const first = await call('/api/v1/agent/devices/qr-login', { method: 'POST', from: 'here', json: { scopes: ['library.read', 'library.write'] } });
  assert.equal(first.status, 201);
  const cancelled = await call('/api/v1/agent/devices/qr-login', { method: 'DELETE', from: 'here' });
  assert.equal(cancelled.status, 200);
  const afterCancel = await call('/oauth/token', {
    method: 'POST',
    form: { grant_type: QR_GRANT_TYPE, client_id: 'fn-internet-ios', ticket: first.json.ticket },
  });
  assert.equal(afterCancel.status, 400);
  assert.equal(afterCancel.json.error, 'invalid_grant');

  // Test ticket expiry directly with injectable clock.
  const login = new ClientLogin(() => service.devices(), () => clock.now);
  const ticket = await login.startQrLogin({ scopes: ['library.read'] });
  assert.ok(login.activeQrLogin());
  clock.now += QR_TICKET_MS + 1000;
  assert.equal(login.activeQrLogin(), null);
  await assert.rejects(
    () => login.token(new URLSearchParams({ grant_type: QR_GRANT_TYPE, client_id: 'fn-internet-ios', ticket: ticket.ticket })),
    err => err.error === 'invalid_grant',
  );
});

test('tailscaleUser restricts remote tailnet requests to the matching Tailscale login', async t => {
  const { call } = await setup(t, { tailscaleUser: 'Owner@Example.org' });

  // Localhost requests remain unaffected.
  assert.equal((await call('/api/v1/server', { from: 'here' })).status, 200);

  // Tailnet request with no Tailscale-User-Login header is rejected.
  const noHeader = await call('/api/v1/server', { from: 'device' });
  assert.equal(noHeader.status, 403);
  // Its own code, so a client can say the owner has to lift the limit, where signing in again would not help.
  assert.equal(noHeader.json.code, 'owner_account_only');

  // Tailnet request with a different Tailscale user is rejected.
  const wrongUser = await call('/api/v1/server', { from: 'device', headers: { 'tailscale-user-login': 'someone-else@example.org' } });
  assert.equal(wrongUser.status, 403);
  assert.equal(wrongUser.json.code, 'owner_account_only');

  // Case-insensitive match succeeds.
  const matchingUser = await call('/api/v1/server', { from: 'device', headers: { 'tailscale-user-login': 'owner@example.org' } });
  assert.equal(matchingUser.status, 200);
  assert.equal(matchingUser.json.tailscaleUserLocked, true);
});
