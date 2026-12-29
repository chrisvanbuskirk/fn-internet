import test from 'node:test';
import assert from 'node:assert/strict';
import { keysRow, moveKeysCommand } from '../ui/src/lib/keys.ts';

test('keys in plain files say why in a development run, and what that means everywhere else', () => {
  const plain = { state: 'plain', store: 'keychain', paused: [] };
  assert.equal(keysRow(plain, 'development').tag, 'Not encrypted');
  assert.match(keysRow(plain, 'development').detail, /^This is a development run/);
  assert.match(keysRow(plain).detail, /not encrypted at rest.*operations guide says how to move them\.$/);
  // Only that one state differs.
  assert.deepEqual(keysRow({ ...plain, state: 'encrypted' }, 'development'), keysRow({ ...plain, state: 'encrypted' }));
});

test('a packaged app says how to encrypt plain keys, with the command for this library', () => {
  const plain = { state: 'plain', store: 'keychain', paused: [] };
  assert.match(keysRow(plain, 'packaged').detail, /until you move them into Keychain\.$/);
  assert.equal(moveKeysCommand(plain, "/Users/you/It's here"),
    "'/Applications/fn internet.app/Contents/MacOS/fn-internet-server' --migrate-credentials --confirm --data-dir '/Users/you/It'\\''s here'");
  // The path is a Mac's, so nothing is made up for another computer, a library that isn't plain, or one with no known folder.
  assert.equal(moveKeysCommand({ ...plain, store: 'credential-manager' }, 'C:/fn'), null);
  assert.equal(moveKeysCommand({ ...plain, state: 'encrypted' }, '/fn'), null);
  assert.equal(moveKeysCommand(plain, null), null);
});
