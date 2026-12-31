import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fetchApiJson, fetchOAuthToken, OAuthTokenError, postProviderJson, ProviderRefusedError } from '../dist/connectors/api-http.js';
import { NEVER_SENT, sendFailed } from '../dist/core/channel-types.js';

const context = () => ({ signal: new AbortController().signal });
function requestStub(t, responseFactory, inspect = () => {}) {
  return t.mock.method(https, 'request', (url, options, callback) => {
    inspect(url, options);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = error => { if (error) req.emit('error', error); return req; };
    req.end = () => queueMicrotask(() => {
      const { status = 200, headers = {}, body = '{}' } = responseFactory(url);
      const res = new PassThrough(); res.statusCode = status; res.headers = headers;
      callback(res);
      if (!res.destroyed) res.end(body);
    });
    return req;
  });
}

test('provider transport pins public DNS and limits credentials to their owning provider', async t => {
  const resolver = t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const inspected = [];
  requestStub(t, () => ({ body: '{"items":[]}' }), (url, options) => {
    options.lookup(url.hostname, {}, (error, address, family) => {
      assert.equal(error, null); assert.equal(address, '8.8.8.8'); assert.equal(family, 4);
    });
    assert.equal(options.agent, false);
    assert.equal(options.headers['Accept-Encoding'], 'identity');
    inspected.push({ url, headers: options.headers });
  });
  await fetchApiJson('https://api.x.com/2/users/by/username/example', { ...context(), bearerToken: 'synthetic-x-secret' });
  await fetchApiJson('https://www.googleapis.com/youtube/v3/channels?part=id', { ...context(), apiKey: 'synthetic-google-secret' });
  await fetchApiJson('https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=example.bsky.social', context());
  assert.equal(resolver.mock.callCount(), 3);
  assert.equal(inspected[0].headers.Authorization, 'Bearer synthetic-x-secret');
  assert.equal(inspected[1].headers['X-Goog-Api-Key'], 'synthetic-google-secret');
  assert.equal(inspected[1].headers.Authorization, undefined);
  assert.equal(inspected[2].headers.Authorization, undefined);
  assert.ok(inspected.every(entry => !entry.url.href.includes('secret')));
});

test('provider transport rejects foreign endpoints and misplaced secrets before DNS', async t => {
  const resolver = t.mock.method(dns, 'lookup', async () => { throw new Error('unexpected DNS'); });
  for (const url of ['http://api.x.com/2/users/1/tweets', 'https://127.0.0.1/2/users/1/tweets', 'https://evil.example/2/users/1/tweets', 'https://api.x.com:8444/2/users/1/tweets', 'https://user:pass@api.x.com/2/users/1/tweets', 'https://api.x.com/2/users/1/tweets#x', 'https://api.x.com/2/tweets/search/all', 'https://api.x.com/2/users/search']) {
    await assert.rejects(fetchApiJson(url, context()));
  }
  await assert.rejects(fetchApiJson('https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed', { ...context(), bearerToken: 'secret' }), /cannot be sent/);
  await assert.rejects(fetchApiJson('https://www.googleapis.com/youtube/v3/channels', { ...context(), bearerToken: 'secret' }), /cannot be sent/);
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { ...context(), apiKey: 'secret' }), /cannot be sent/);
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { ...context(), bearerToken: 'secret\r\ninjected' }), /Invalid provider credential/);
  assert.equal(resolver.mock.callCount(), 0);
});

test('provider transport rejects mixed private DNS and does not follow redirects', async t => {
  const resolver = t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]);
  const request = requestStub(t, () => ({ status: 302, headers: { location: 'https://evil.example/steal' }, body: 'secret-provider-body' }));
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { ...context(), bearerToken: 'secret' }), /non-public/);
  assert.equal(request.mock.callCount(), 0);
  resolver.mock.restore();
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { ...context(), bearerToken: 'secret' }), error => error.message === 'Provider returned HTTP 302.');
  assert.equal(request.mock.callCount(), 1);
});

test('provider transport bounds JSON bodies and keeps response and network errors private', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  for (const response of [
    { status: 401, body: 'secret echoed by provider' },
    { headers: { 'content-encoding': 'gzip' }, body: 'compressed' },
    { headers: { 'content-length': String(3 * 1024 * 1024) } },
    { body: 'x'.repeat(2 * 1024 * 1024 + 1) },
    { body: 'secret, not json' },
  ]) {
    const request = requestStub(t, () => response);
    await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { ...context(), bearerToken: 'private-token' }), error => !error.message.includes('secret') && !error.message.includes('private-token') && !error.message.includes('api.x.com'));
    request.mock.restore();
  }
  t.mock.method(https, 'request', () => { throw new Error('Network error containing private-token'); });
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { ...context(), bearerToken: 'private-token' }), error => error.message === 'Provider request failed.');
});

test('provider transport honors cancellation before and during DNS', { timeout: 1000 }, async t => {
  const resolver = t.mock.method(dns, 'lookup', () => new Promise(() => {}));
  const aborted = new AbortController(); aborted.abort(new Error('private cancellation details'));
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { signal: aborted.signal }), /Provider request canceled/);
  assert.equal(resolver.mock.callCount(), 0);
  const controller = new AbortController();
  const fetching = fetchApiJson('https://api.x.com/2/users/1/tweets', { signal: controller.signal });
  controller.abort();
  await assert.rejects(fetching, /Provider request canceled/);
});

test('OAuth exchanges use fixed endpoints, form bodies and provider-specific client authentication', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const requests = [];
  t.mock.method(https, 'request', (url, options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = body => {
      requests.push({ url, options, form: new URLSearchParams(body) });
      queueMicrotask(() => { const res = new PassThrough(); res.statusCode = 200; res.headers = {}; callback(res); res.end('{"access_token":"fixture"}'); });
    };
    return req;
  });
  const fields = { clientId: 'fixture-client', clientSecret: 'fixture-secret', grantType: 'authorization_code', code: 'fixture-code', codeVerifier: 'fixture-verifier', redirectUri: 'http://127.0.0.1:4317/api/v1/accounts/x/callback' };
  await fetchOAuthToken('x', fields, context().signal);
  await fetchOAuthToken('youtube', { ...fields, grantType: 'refresh_token', refreshToken: 'fixture-refresh' }, context().signal);
  assert.equal(requests[0].url.href, 'https://api.x.com/2/oauth2/token');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(Buffer.from(requests[0].options.headers.Authorization.slice(6), 'base64').toString(), 'fixture-client:fixture-secret');
  assert.equal(requests[0].form.get('code_verifier'), 'fixture-verifier');
  assert.equal(requests[0].form.get('client_secret'), null);
  assert.equal(requests[1].url.href, 'https://oauth2.googleapis.com/token');
  assert.equal(requests[1].form.get('client_secret'), 'fixture-secret');
  assert.equal(requests[1].form.get('refresh_token'), 'fixture-refresh');
  assert.equal(requests[1].options.headers.Authorization, undefined);
  assert.ok(requests.every(request => !request.url.href.includes('fixture')));
});

test('a provider saying no to a write is a refusal, whatever its answer looks like', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  for (const [status, body] of [[403, '<html>Forbidden</html>'], [400, ''], [401, '{"title":"Unauthorized"}'], [400, '{"error":"invalid_grant"}']]) {
    const stub = requestStub(t, () => ({ status, body }));
    await assert.rejects(postProviderJson('https://api.x.com/2/tweets', { text: 'synthetic' }, { ...context(), bearerToken: 'synthetic-token' }), error => {
      assert.ok(error instanceof ProviderRefusedError, `${status} ${body}`);
      assert.equal(error.status, status);
      assert.equal(sendFailed('X', error).message, NEVER_SENT('X'));
      return true;
    });
    stub.mock.restore();
  }
});

test('OAuth error descriptions stay private and token redirects are never followed', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const fields = { clientId: 'fixture-client', clientSecret: 'fixture-secret', grantType: 'refresh_token', refreshToken: 'fixture-refresh' };
  const invalid = requestStub(t, () => ({ status: 400, body: JSON.stringify({ error: 'invalid_grant', error_description: 'echoed fixture-secret fixture-refresh' }) }));
  await assert.rejects(fetchOAuthToken('youtube', fields, context().signal), error => error instanceof OAuthTokenError && error.reason === 'invalid_grant' && !error.message.includes('fixture'));
  invalid.mock.restore();
  const redirect = requestStub(t, () => ({ status: 302, headers: { location: 'https://evil.example/token' } }));
  await assert.rejects(fetchOAuthToken('x', fields, context().signal), /HTTP 302/);
  assert.equal(redirect.mock.callCount(), 1);
});
