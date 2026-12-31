import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CREATE_AUTOMATION,
  composerDraft,
  composerIntent,
  consumeComposerIntent,
  setComposerDraft,
  setComposerIntent,
} from '../ui/src/lib/composer-draft.ts';

test('composer draft and intent slots stay independent across consumption', () => {
  setComposerDraft(CREATE_AUTOMATION);
  setComposerIntent('automation');

  assert.equal(composerDraft(), CREATE_AUTOMATION);
  assert.equal(composerIntent(), 'automation');

  // Clearing the composer draft does not clear pending intent for the parent Agent view.
  setComposerDraft('');
  assert.equal(composerDraft(), '');
  assert.equal(composerIntent(), 'automation');

  // Consuming intent returns it once and clears it so later navigations return to default.
  assert.equal(consumeComposerIntent(), 'automation');
  assert.equal(composerIntent(), null);
  assert.equal(consumeComposerIntent(), null);
});
