import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';

test('account reconciliation is an explicit protected mutation and cannot adopt manual sources through HTTP', async t => {
  const calls = [];
  const result = { provider: 'youtube', status: 'ok', added: 1, existing: 3, removed: 1, restored: 0, total: 4,
    checkedAt: '2026-11-01T00:00:00.000Z', nextCheckAt: '2026-11-02T00:00:00.000Z' };
  const server = createWebServer({ accountReconcile: async (...args) => { calls.push(args); return result; }, requestKeysAbandoned: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const call = (method, body, extraHeaders = {}, suffix = '') => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port,
      path: '/api/v1/accounts/youtube/reconcile' + suffix, method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }), ...extraHeaders } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  assert.equal((await call('GET')).status, 405);
  assert.equal((await call('POST', {}, { 'x-fn-internet': '' })).status, 403);
  assert.equal((await call('POST', {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call('POST', { adoptExisting: true })).status, 400);
  assert.equal((await call('POST', {}, {}, '?force=true')).status, 400);
  assert.deepEqual(calls, []);
  const response = await call('POST', {});
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, result);
  assert.deepEqual(calls, [['youtube', { force: true }]]);
});
