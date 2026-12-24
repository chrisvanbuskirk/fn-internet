import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CREATE_AUTOMATION,
  automationStarterPrompts,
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

test('automationStarterPrompts adapts suggestions to library sources and readable sections', () => {
  assert.deepEqual(automationStarterPrompts(new Set(), [], false), []);

  const savedOnly = automationStarterPrompts(new Set(), ['saved-page'], false);
  assert.equal(savedOnly.length, 1);
  assert.match(savedOnly[0], /^Create an automation:.*Saved links/);

  const full = automationStarterPrompts(new Set(['rss', 'bluesky']), ['rss', 'bluesky', 'saved-page'], true);
  assert.equal(full.length, 4);
  assert.ok(full.every(prompt => prompt.startsWith(CREATE_AUTOMATION)));
});
