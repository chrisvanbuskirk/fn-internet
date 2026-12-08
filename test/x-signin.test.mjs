// When X stops accepting the saved sign-in: the app says so and asks to reconnect, nothing is charged for a request that
// never went out, and every message says why in the app's own words. X is a stand-in throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InternetService } from '../dist/core/service.js';
import { createXConnector } from '../dist/connectors/x.js';
import { OAuthTokenError, oauthRefusal } from '../dist/connectors/api-http.js';
import { xFeedSettings } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const callback = 'http://127.0.0.1:4317/api/v1/accounts/x/callback';

async function signedIn(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-x-signin-')));
  let now = Date.parse('2026-11-07T18:00:00Z');
  let renew = async () => ({ token_type: 'bearer', access_token: 'fixture-secret-access', refresh_token: 'fixture-secret-refresh', expires_in: 7200, scope: 'tweet.read users.read follows.read offline.access' });
  let following = async () => ({ data: [{ id: '1', username: 'avery', name: 'Avery' }] });
  const sent = [];
  const api = async value => {
    const url = new URL(value);
    sent.push(url.pathname);
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'fixture', name: 'Fixture' } };
    if (url.pathname.endsWith('/following')) return following();
    if (url.pathname.endsWith('/reverse_chronological')) return { data: [], meta: { result_count: 0 } };
    throw new Error('Unexpected request');
  };
  const options = { apiFetcher: api, now: () => now, tokenFetcher: (...args) => renew(...args) };
  const service = new InternetService(dir, [createXConnector(api)], options);
  service.accountConfigure('x', { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
  const auth = service.accountAuthorize('x', callback);
  await service.accountCallback('x', { state: auth.state, code: 'fixture' }, callback);
  await service.accountImport('x');
  service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true, activateFollows: true });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  return {
    service, sent,
    expire: () => { now += 3 * 3600_000; },
    renewWith: fn => { renew = fn; },
    followingWith: fn => { following = fn; },
    x: () => service.accountStatus().items.find(item => item.provider === 'x'),
  };
}

test('X\'s answer to a used refresh token counts as a sign-in that is gone', () => {
  assert.equal(oauthRefusal('invalid_request', 'refresh'), 'invalid_grant', 'X says invalid_request where the standard says invalid_grant');
  assert.equal(oauthRefusal('invalid_request', 'code'), 'request_failed', 'a code exchange that fails is not a lost sign-in');
  for (const reason of ['invalid_grant', 'invalid_client', 'access_denied']) assert.equal(oauthRefusal(reason, 'refresh'), reason);
  for (const odd of [undefined, '', 'server_error', { error: 'invalid_grant' }]) assert.equal(oauthRefusal(odd, 'refresh'), 'request_failed');
});

test('a refused renewal asks to reconnect, sends nothing to X, and gives the allowance back', async t => {
  const f = await signedIn(t);
  f.expire();
  f.renewWith(async () => { throw new OAuthTokenError(oauthRefusal('invalid_request', 'refresh')); });
  const before = f.sent.length;
  const result = await f.service.xFeedRefresh({ force: true });
  assert.equal(result.status, 'error');
  assert.match(result.error, /^X collection didn't start: Authorization expired or was revoked\. Reconnect this account\. Nothing was sent to X, so nothing was charged\.$/);
  assert.equal(f.sent.length, before, 'no post request went out');
  assert.equal(f.service.xFeed().budget.usedOrReservedCents, 0, 'the reserved allowance came back');
  assert.equal(f.x().connected, false, 'the account no longer claims to be connected');
  assert.equal(f.x().status, 'needs_authorization');
  // With nobody signed in, nothing more is tried or held, and the page says to connect rather than showing an error.
  assert.equal((await f.service.xFeedRefresh({ force: true })).reason, 'not_connected');
  assert.equal(f.service.xFeed().account.connected, false);
});

test('a failed collection says when it was tried', async t => {
  const f = await signedIn(t);
  f.expire();
  f.renewWith(async () => { throw new Error('offline'); });
  const result = await f.service.xFeedRefresh({ force: true });
  const page = f.service.xFeed();
  assert.equal(page.lastError, result.error);
  assert.equal(page.lastAttemptAt, '2026-11-07T21:00:00.000Z');
});

test('a renewal that fails for another reason keeps the sign-in, and still charges nothing', async t => {
  const f = await signedIn(t);
  f.expire();
  f.renewWith(async () => { throw new Error('socket hang up fixture-secret-refresh'); });
  const result = await f.service.xFeedRefresh({ force: true });
  assert.equal(result.status, 'error');
  assert.match(result.error, /^X collection didn't start: Could not obtain account authorization\./);
  assert.match(result.error, /Nothing was sent to X, so nothing was charged\.$/);
  assert.ok(!result.error.includes('fixture-secret'), 'nothing from the failure itself is shown');
  assert.equal(f.service.xFeed().budget.usedOrReservedCents, 0);
  assert.equal(f.x().connected, true, 'a passing failure is not a lost sign-in');
});

test('signing in again clears the errors from before it, and keeps when things ran', async t => {
  const f = await signedIn(t);
  f.expire();
  f.renewWith(async () => { throw new Error('offline'); });
  await f.service.xFeedRefresh({ force: true });
  f.followingWith(async () => { throw new Error('Provider returned HTTP 503.'); });
  await f.service.accountReconcile('x', { force: true });
  const before = f.service.xFeed();
  assert.ok(before.lastError);
  assert.ok(f.x().reconciliation.lastError);
  f.renewWith(async () => ({ token_type: 'bearer', access_token: 'fixture-secret-access-2', refresh_token: 'fixture-secret-refresh-2', expires_in: 7200, scope: 'tweet.read users.read follows.read offline.access' }));
  const auth = f.service.accountAuthorize('x', callback);
  await f.service.accountCallback('x', { state: auth.state, code: 'fixture-again' }, callback);
  const after = f.service.xFeed();
  assert.equal(after.lastError, null, 'collection');
  assert.equal(f.x().reconciliation.lastError, null, 'follow check');
  assert.equal(after.lastAttemptAt, before.lastAttemptAt, 'when it last tried stays');
  assert.equal(after.budget.usedOrReservedCents, before.budget.usedOrReservedCents, 'the allowance is untouched');
});

test('a follow check that fails says why, by status, never by X\'s words', async t => {
  const f = await signedIn(t);
  f.followingWith(async () => { throw new Error('Provider returned HTTP 402. CreditsDepleted fixture-secret-access'); });
  const result = await f.service.accountReconcile('x', { force: true });
  assert.equal(result.status, 'error');
  assert.equal(result.error, 'Could not check X follows. X answered with HTTP 402, which means the developer account has no credit left. Existing sources were preserved. Check account access and try again later.');
  f.followingWith(async () => { throw new Error('Unreadable fixture-secret-access'); });
  const plain = await f.service.accountReconcile('x', { force: true });
  assert.equal(plain.error, 'Could not check X follows. Existing sources were preserved. Check account access and try again later.');
  assert.equal(f.x().reconciliation.lastError, plain.error);
  assert.ok(f.x().reconciliation.lastAttemptAt);
});
