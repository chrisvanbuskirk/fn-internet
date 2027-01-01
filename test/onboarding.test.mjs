import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { DatabaseSync } from 'node:sqlite';
import { InternetService } from '../dist/core/service.js';
import { ONBOARDING_STATE, LIBRARY_FILE } from '../dist/core/store.js';
import { restoreBackup } from '../dist/core/backups.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { otherDevice } from './fixtures/other-device.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

function makeService(t, { seedSource = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fn-onboarding-test-'));
  const dir = plainLibrary(join(root, 'library'));
  const connector = {
    id: 'rss',
    name: 'Website',
    description: 'Synthetic',
    configSchema: z.strictObject({ url: z.string() }),
    sync: async () => ({ items: [] }),
  };
  let now = Date.parse('2026-12-09T12:00:00.000Z');
  const service = new InternetService(dir, [connector], { now: () => now });
  if (seedSource) {
    service.sourceAdd({ connectorId: 'rss', name: 'Example', config: { url: 'https://example.com/feed.xml' } });
  }
  let closed = false;
  const close = () => { if (!closed) { closed = true; service.close(); } };
  t.after(() => { close(); rmSync(root, { force: true, recursive: true }); });
  return { root, dir, service, close, advance: ms => { now += ms; } };
}

test('a brand-new library seeds onboarding pending and shows it only on this computer when empty', t => {
  const { service } = makeService(t);
  const local = service.onboardingGet(true);
  assert.equal(local.state.status, 'pending');
  assert.equal(local.state.step, null);
  assert.deepEqual(local.state.selectedKinds, []);
  assert.deepEqual(local.state.selectedSocial, []);
  assert.equal(local.state.completedAt, null);
  assert.equal(local.shouldShow, true);

  // Remote tailnet clients never see onboarding.
  assert.equal(service.onboardingGet(false).shouldShow, false);
});

test('pending onboarding stays hidden when sources or saved items already exist', t => {
  const { service } = makeService(t, { seedSource: true });
  const view = service.onboardingGet(true);
  assert.equal(view.state.status, 'pending');
  assert.equal(view.shouldShow, false);

  // Explicitly starting setup sets in_progress so it stays open even with sources.
  const started = service.onboardingUpdate({ status: 'in_progress', step: 'websites' });
  assert.equal(started.state.status, 'in_progress');
  assert.equal(started.state.step, 'websites');
  assert.equal(started.shouldShow, true);

  // Every screen the wizard saves is one the server takes.
  for (const step of ['helper', 'server', 'finish']) assert.equal(service.onboardingUpdate({ step }).state.step, step);
});

test('a missing or corrupted onboarding key (existing library) never opens the wizard even with zero sources', t => {
  const { dir, close } = makeService(t);
  close();
  const db = new DatabaseSync(join(dir, LIBRARY_FILE));
  db.prepare('DELETE FROM library_settings WHERE key = ?').run(ONBOARDING_STATE);
  db.close();

  const reopened = new InternetService(dir, []);
  try {
    const view = reopened.onboardingGet(true);
    assert.equal(view.state.status, 'completed');
    assert.equal(view.shouldShow, false);

    // A partial PATCH omitting status does not fabricate completedAt on an existing library.
    const partial = reopened.onboardingUpdate({ step: 'agent' });
    assert.equal(partial.state.status, 'completed');
    assert.equal(partial.state.completedAt, null);
  } finally {
    reopened.close();
  }

  // Corrupted stored value falls back cleanly to completed / shouldShow: false.
  const db2 = new DatabaseSync(join(dir, LIBRARY_FILE));
  db2.prepare('INSERT INTO library_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(ONBOARDING_STATE, JSON.stringify({ status: 'bogus', completedAt: 'not-a-date' }));
  db2.close();
  const corrupted = new InternetService(dir, []);
  try {
    assert.equal(corrupted.onboardingGet(true).shouldShow, false);
  } finally {
    corrupted.close();
  }
});

test('a restored backup strips onboarding.state so it never re-opens first-run setup', async t => {
  const { root, service } = makeService(t);
  service.onboardingUpdate({ status: 'in_progress', step: 'websites', selectedSocial: ['bluesky'] });
  assert.equal(service.onboardingGet(true).shouldShow, true);

  const backup = await service.backupCreate();
  const restoredDir = join(root, 'restored');
  restoreBackup(backup.path, restoredDir);
  plainLibrary(restoredDir);

  const restored = new InternetService(restoredDir, []);
  try {
    const view = restored.onboardingGet(true);
    assert.equal(view.state.status, 'completed');
    assert.equal(view.shouldShow, false);
  } finally {
    restored.close();
  }
});

test('onboardingUpdate normalizes selectedKinds and selectedSocial, preserves/sets completedAt, and validates strictly', t => {
  const { service, advance } = makeService(t);
  const mid = service.onboardingUpdate({
    status: 'in_progress',
    step: 'choose',
    selectedKinds: ['people', 'websites', 'people'],
    selectedSocial: ['x', 'bluesky', 'x'],
  });
  assert.deepEqual(mid.state.selectedKinds, ['websites', 'people']);
  assert.deepEqual(mid.state.selectedSocial, ['bluesky', 'x']);
  assert.equal(mid.state.completedAt, null);
  assert.equal(mid.shouldShow, true);

  const cleared = service.onboardingUpdate({ selectedKinds: [], selectedSocial: [], step: null });
  assert.deepEqual(cleared.state.selectedKinds, []);
  assert.deepEqual(cleared.state.selectedSocial, []);
  assert.equal(cleared.state.step, null);

  const done = service.onboardingUpdate({ status: 'completed', step: 'finish' });
  assert.equal(done.state.status, 'completed');
  assert.equal(done.state.completedAt, '2026-12-09T12:00:00.000Z');
  assert.equal(done.shouldShow, false);

  advance(60_000);
  const doneAgain = service.onboardingUpdate({ status: 'completed' });
  assert.equal(doneAgain.state.completedAt, '2026-12-09T12:00:00.000Z', 're-completing preserves original completedAt');

  const reopened = service.onboardingUpdate({ status: 'in_progress', step: 'welcome' });
  assert.equal(reopened.state.completedAt, null);
  assert.equal(reopened.shouldShow, true);

  const skipped = service.onboardingUpdate({ status: 'skipped' });
  assert.equal(skipped.shouldShow, false);

  assert.throws(() => service.onboardingUpdate({ status: 'unknown' }));
  assert.throws(() => service.onboardingUpdate({ step: 'not-a-step' }));
  assert.throws(() => service.onboardingUpdate({ selectedKinds: ['websites', 'podcasts', 'youtube', 'people', 'websites'] }));
  assert.throws(() => service.onboardingUpdate({ selectedSocial: ['bluesky', 'mastodon', 'x', 'bluesky'] }));
  assert.throws(() => service.onboardingUpdate({ extra: true }));
});

test('GET and PATCH /api/v1/onboarding enforce local-only mutations, scopes, markers, and Idempotency-Key', async t => {
  const { service } = makeService(t);
  const tailHost = 'reader.tailtest.ts.net:8444';
  const server = createWebServer(service, { tailscaleOrigin: `https://${tailHost}` });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/v1`;
  const req = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const init = { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json', 'X-Fn-Internet': '1' } : {}), ...headers } };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await fetch(`${base}${path}`, init);
    return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
  };

  // Local GET shows pending onboarding on empty fresh library.
  const first = await req('/onboarding');
  assert.equal(first.status, 200);
  assert.equal(first.data.shouldShow, true);
  assert.equal(first.data.state.status, 'pending');

  // Invalid method and unknown query params rejected.
  assert.equal((await req('/onboarding', { method: 'POST', body: {} })).status, 405);
  assert.equal((await req('/onboarding?foo=1')).status, 400);

  // Missing mutation marker gets 403.
  const noMarker = await fetch(`${base}/onboarding`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'in_progress' }) });
  assert.equal(noMarker.status, 403);

  // Local PATCH updates state and supports Idempotency-Key replay and reuse detection.
  const key = 'onboarding-idem-key-1';
  const p1 = await req('/onboarding', { method: 'PATCH', body: { status: 'in_progress', step: 'podcasts', selectedKinds: ['podcasts', 'websites'], selectedSocial: ['bluesky'] }, headers: { 'Idempotency-Key': key } });
  assert.equal(p1.status, 200);
  assert.equal(p1.data.state.step, 'podcasts');
  assert.deepEqual(p1.data.state.selectedKinds, ['websites', 'podcasts']);
  assert.deepEqual(p1.data.state.selectedSocial, ['bluesky']);

  const replay = await req('/onboarding', { method: 'PATCH', body: { status: 'in_progress', step: 'podcasts', selectedKinds: ['podcasts', 'websites'], selectedSocial: ['bluesky'] }, headers: { 'Idempotency-Key': key } });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');

  const reused = await req('/onboarding', { method: 'PATCH', body: { status: 'skipped' }, headers: { 'Idempotency-Key': key } });
  assert.equal(reused.status, 422);
  assert.equal(reused.data.code, 'key_reused');

  // Remote device with library.read gets shouldShow: false on GET and scope_missing 403 on PATCH.
  const readerHeaders = { 'x-forwarded-host': tailHost, ...(await otherDevice(service, ['library.read'])) };
  const remoteGet = await req('/onboarding', { headers: readerHeaders });
  assert.equal(remoteGet.status, 200);
  assert.equal(remoteGet.data.shouldShow, false);
  const remoteReadPatch = await req('/onboarding', { method: 'PATCH', body: { status: 'skipped' }, headers: readerHeaders });
  assert.equal(remoteReadPatch.status, 403);
  assert.equal(remoteReadPatch.data.code, 'scope_missing');

  // Remote device with library.write still gets this_computer_only 403 on PATCH.
  const writerHeaders = { 'x-forwarded-host': tailHost, ...(await otherDevice(service, ['library.read', 'library.write'])) };
  const remoteWritePatch = await req('/onboarding', { method: 'PATCH', body: { status: 'skipped' }, headers: writerHeaders });
  assert.equal(remoteWritePatch.status, 403);
  assert.equal(remoteWritePatch.data.code, 'this_computer_only');
});
