import assert from 'node:assert/strict';
import test from 'node:test';
import { canRetryLiveExchange, notReadyReason, runtimeInUse, storedRetryTarget } from '../ui/src/lib/runtimes.ts';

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

test('storedRetryTarget enforces authority, scope, continuation, side-effect, and runtime readiness checks', () => {
  const runtimes = [runtime('claude-code', true), runtime('codex', false)];
  const baseChat = {
    id: 'c1', title: 'Chat', named: false, runtime: 'claude-code', model: 'sonnet', archived: false,
    messageCount: 2, origin: 'chat', waiting: 0, createdAt: '2026-12-27T00:00:00Z', updatedAt: '2026-12-27T00:00:00Z',
  };
  const userMsg = (extra = {}) => ({
    id: 'u1', seq: 1, role: 'user', text: 'Summarize this', scope: null, citations: [], proposals: [],
    complete: true, readUntrusted: false, error: null, createdAt: '2026-12-27T00:00:00Z', ...extra,
  });
  const asstMsg = (extra = {}) => ({
    id: 'a1', seq: 2, role: 'assistant', text: '', citations: [], proposals: [],
    complete: true, error: 'Stopped before answering.', createdAt: '2026-12-27T00:00:01Z', ...extra,
  });

  // Normal person turn with item scope + wholeArticle + chosen reply is preserved verbatim.
  const scope = { kind: 'item', itemId: 'item-1', wholeArticle: true };
  const ok = storedRetryTarget(
    { ...baseChat, origin: 'item', context: { kind: 'item', itemId: 'item-1', title: 'Story', connectorId: 'rss', removed: false } },
    [userMsg({ scope, chosen: true }), asstMsg()],
    1,
    runtimes,
  );
  assert.deepEqual(ok, { question: 'Summarize this', scope, runtime: 'claude-code', model: 'sonnet', suggested: true });

  // Program-authored or imported user message (readUntrusted: true) inside a person chat MUST be blocked.
  assert.equal(storedRetryTarget(baseChat, [userMsg({ readUntrusted: true }), asstMsg()], 1, runtimes), null);

  // Continuation message (preceded by assistant, not user) MUST be blocked.
  assert.equal(storedRetryTarget(baseChat, [userMsg(), asstMsg({ error: null }), asstMsg({ id: 'a2', seq: 3 })], 2, runtimes), null);

  // Turn with committed side effects or open/applied cards MUST be blocked.
  assert.equal(storedRetryTarget(baseChat, [userMsg(), asstMsg({ hasSideEffects: true })], 1, runtimes), null);
  assert.equal(storedRetryTarget(baseChat, [userMsg(), asstMsg({ proposals: [{ status: 'open' }] })], 1, runtimes), null);
  assert.equal(storedRetryTarget(baseChat, [userMsg(), asstMsg({ proposals: [{ status: 'applied' }] })], 1, runtimes), null);

  // Unready runtime, automation, program chat, and removed item scope MUST be blocked.
  assert.equal(storedRetryTarget({ ...baseChat, runtime: 'codex' }, [userMsg(), asstMsg()], 1, runtimes), null);
  assert.equal(storedRetryTarget({ ...baseChat, automationId: 'auto-1' }, [userMsg(), asstMsg()], 1, runtimes), null);
  assert.equal(storedRetryTarget({ ...baseChat, origin: 'program' }, [userMsg(), asstMsg()], 1, runtimes), null);
  assert.equal(
    storedRetryTarget(
      { ...baseChat, origin: 'item', context: { kind: 'item', itemId: 'item-1', title: null, connectorId: null, removed: true } },
      [userMsg({ scope }), asstMsg()],
      1,
      runtimes,
    ),
    null,
  );
});

test('canRetryLiveExchange blocks unready runtimes, continuations, side effects, and active cards', () => {
  const runtimes = [runtime('claude-code', true), runtime('codex', false)];
  const base = {
    running: false, started: true, error: 'Stopped before finishing.', hasSideEffects: false,
    changes: [], proposals: [], continuations: [], sent: { runtime: 'claude-code' },
  };
  assert.equal(canRetryLiveExchange(base, false, 'item:1', runtimes), true);
  assert.equal(canRetryLiveExchange(base, true, 'item:1', runtimes), false);
  assert.equal(canRetryLiveExchange({ ...base, sent: { runtime: 'codex' } }, false, 'item:1', runtimes), false);
  assert.equal(canRetryLiveExchange({ ...base, continuations: [{ id: 'c1' }] }, false, 'item:1', runtimes), false);
  assert.equal(canRetryLiveExchange({ ...base, hasSideEffects: true }, false, 'item:1', runtimes), false);
  assert.equal(canRetryLiveExchange({ ...base, changes: [{ id: 'u1' }] }, false, 'item:1', runtimes), false);
  assert.equal(canRetryLiveExchange({ ...base, proposals: [{ state: 'open' }] }, false, 'item:1', runtimes), false);
  assert.equal(canRetryLiveExchange({ ...base, started: false }, false, 'item:1', runtimes), false);
  assert.equal(canRetryLiveExchange({ ...base, started: false }, false, 'chat:c1', runtimes), true);
});
