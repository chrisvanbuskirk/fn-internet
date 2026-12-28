import test from 'node:test';
import assert from 'node:assert/strict';
import { keysRow } from '../ui/src/lib/keys.ts';

test('keys in plain files say why in a development run, and what that means everywhere else', () => {
  const plain = { state: 'plain', store: 'keychain', paused: [] };
  assert.equal(keysRow(plain, true).tag, 'Not encrypted');
  assert.match(keysRow(plain, true).detail, /^This is a development run/);
  assert.match(keysRow(plain).detail, /not encrypted at rest.*operations guide says how to move them\.$/);
  // Only that one state differs.
  assert.deepEqual(keysRow({ ...plain, state: 'encrypted' }, true), keysRow({ ...plain, state: 'encrypted' }));
});
