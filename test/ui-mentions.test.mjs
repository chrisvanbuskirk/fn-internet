import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionAt, mentionStep, withMention } from '../ui/src/lib/mentions.ts';

test('an @ being typed is found at the caret, and only where a word starts', () => {
  assert.deepEqual(mentionAt('Quiet @av', 9), { start: 6, query: 'av' });
  assert.deepEqual(mentionAt('@', 1), { start: 0, query: '' });
  assert.deepEqual(mentionAt('Quiet @av and more', 9), { start: 6, query: 'av' }, 'the caret can be mid-sentence');
  assert.deepEqual(mentionAt('Quiet (@av', 10), { start: 7, query: 'av' });
  assert.deepEqual(mentionAt('Quiet @rowan@mastodon.ex', 24), { start: 6, query: 'rowan@mastodon.ex' }, 'a Mastodon handle has two');
  assert.deepEqual(mentionAt('Quiet @iris.example.com', 23), { start: 6, query: 'iris.example.com' }, 'a Bluesky handle has dots');
  assert.equal(mentionAt('Write to me@example.com', 23), null, 'an email address is not a mention');
  assert.equal(mentionAt('Quiet @avery ', 13), null, 'a space ends it');
  assert.equal(mentionAt('Quiet avery', 11), null);
  assert.equal(mentionAt('Quiet @a@b@c', 12), null, 'nobody has three');
});

test('choosing someone replaces only what was typed, and leaves the caret after it', () => {
  const typed = 'Quiet @av';
  assert.deepEqual(withMention(typed, mentionAt(typed, 9), 9, '@avery on Bluesky'), { text: 'Quiet @avery on Bluesky ', caret: 24 });
  const middle = 'Quiet @av and @kai';
  assert.deepEqual(withMention(middle, mentionAt(middle, 9), 9, '@avery'), { text: 'Quiet @avery and @kai', caret: 13 }, 'no second space');
  const inside = 'Quiet @avery please';
  assert.deepEqual(withMention(inside, mentionAt(inside, 8), 8, '@avery_lin'), { text: 'Quiet @avery_lin please', caret: 17 }, 'the rest of the word goes too');
  const nameOnly = 'Make @gra';
  assert.deepEqual(withMention(nameOnly, mentionAt(nameOnly, 9), 9, 'Grace Example on Bluesky'), { text: 'Make Grace Example on Bluesky ', caret: 30 }, 'someone with no handle yet is written by name');
});

test('the arrow keys go round the list', () => {
  assert.equal(mentionStep(0, 3, 1), 1);
  assert.equal(mentionStep(2, 3, 1), 0);
  assert.equal(mentionStep(0, 3, -1), 2);
  assert.equal(mentionStep(0, 0, 1), 0);
});
