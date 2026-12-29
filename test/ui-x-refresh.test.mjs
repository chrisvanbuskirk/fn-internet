import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshMessage } from '../ui/src/lib/x-refresh.ts';

test('an X collection says what it did in one sentence, wherever it was started', () => {
  assert.equal(refreshMessage({ status: 'ok', inserted: 12, fetched: 50 }), '12 new posts from 50 returned.');
  assert.equal(refreshMessage({ status: 'error', error: 'X collection didn\'t start.' }), 'X collection didn\'t start.');
  assert.equal(refreshMessage({ status: 'error' }), 'The refresh did not finish.');
  assert.equal(refreshMessage({ status: 'skipped', reason: 'budget_exhausted' }), 'Today’s post allowance is used. Stored posts are still here.');
  assert.equal(refreshMessage({ status: 'skipped', reason: 'toString' }), 'Nothing was refreshed.', 'only its own reasons');
  assert.equal(refreshMessage({ status: 'skipped' }), 'Nothing was refreshed.');
});
