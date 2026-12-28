import assert from 'node:assert/strict';
import test from 'node:test';
import { notReadyReason, runtimeInUse } from '../ui/src/lib/runtimes.ts';

const runtime = (id, ready, extra = {}) => ({ id, name: id, ready, problem: null, ...extra });

test('a picked agent stays picked while it is not ready, so a question never moves to another company by itself', () => {
  const runtimes = [runtime('claude-code', false), runtime('codex', true), runtime('local-model', false, { plan: 'self-hosted' })];
  assert.equal(runtimeInUse(runtimes, 'claude-code').id, 'claude-code');
  assert.equal(runtimeInUse(runtimes, 'local-model').id, 'local-model');
  assert.equal(runtimeInUse(runtimes, 'codex').id, 'codex');
});

test('with nothing picked the first ready agent is used, and none ready means no agent', () => {
  const runtimes = [runtime('claude-code', false), runtime('codex', true), runtime('grok-build', true)];
  assert.equal(runtimeInUse(runtimes, null).id, 'codex');
  assert.equal(runtimeInUse(runtimes, 'no-longer-offered').id, 'codex');
  assert.equal(runtimeInUse([runtime('claude-code', false)], null), undefined);
  assert.equal(runtimeInUse([], 'codex'), undefined);
});

test('why an agent is not ready names it once', () => {
  assert.equal(notReadyReason({ name: 'Codex', problem: 'Codex is not installed. Set it up in Settings → Agent.' }), 'Codex is not installed. Set it up in Settings → Agent.');
  assert.equal(notReadyReason({ name: 'Local model', problem: 'Could not reach studio.' }), "Local model isn't ready. Could not reach studio.");
  assert.equal(notReadyReason({ name: 'Codex', problem: null }), "Codex isn't ready.");
});
