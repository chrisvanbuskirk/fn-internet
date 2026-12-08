import test from 'node:test';
import assert from 'node:assert/strict';
import { canStep, currentEntry, rememberItem, replaceVisit, startTrail, stepTrail, visit } from '../ui/src/lib/history.ts';

const walk = (...hashes) => hashes.reduce(visit, startTrail('#today'));
const hashes = trail => trail.entries.map(entry => entry.hash);

test('a new app has nowhere to go', () => {
  const trail = startTrail('#today');
  assert.equal(canStep(trail, -1), false);
  assert.equal(canStep(trail, 1), false);
  assert.equal(stepTrail(trail, -1), trail, 'stepping off either end changes nothing');
  assert.equal(stepTrail(trail, 1), trail);
});

test('places and connection pages are steps, and the arrows walk them both ways', () => {
  let trail = walk('#saved', '#connections', '#connection/source/a%20b?from=youtube');
  assert.deepEqual(hashes(trail), ['today', 'saved', 'connections', 'connection/source/a%20b?from=youtube']);
  trail = stepTrail(trail, -1);
  assert.equal(currentEntry(trail).hash, 'connections');
  assert.equal(canStep(trail, 1), true);
  trail = stepTrail(stepTrail(trail, -1), -1);
  assert.equal(currentEntry(trail).hash, 'today');
  assert.equal(canStep(trail, -1), false);
  trail = stepTrail(trail, 1);
  assert.equal(currentEntry(trail).hash, 'saved');
});

test("the address change an arrow causes isn't a new step", () => {
  const stepped = stepTrail(walk('#saved', '#connections'), -1);
  assert.equal(visit(stepped, '#saved'), stepped);
  assert.equal(canStep(stepped, 1), true, 'forward survives it');
});

test('going somewhere new from the middle drops what was ahead', () => {
  const trail = visit(stepTrail(walk('#saved', '#connections'), -1), '#settings');
  assert.deepEqual(hashes(trail), ['today', 'saved', 'settings']);
  assert.equal(canStep(trail, 1), false);
});

test('two spellings of one page are not a step', () => {
  const trail = startTrail('');
  assert.equal(visit(trail, '#today'), trail);
  assert.equal(visit(trail, '#nonsense'), trail, 'an unknown address opens Today');
  assert.equal(visit(startTrail('#connections'), '#connection/threads').entries.length, 1);
  assert.equal(visit(startTrail('#source/a'), '#source/b').entries.length, 2, 'different sources are different places');
  assert.equal(visit(startTrail('#agent'), '#agent/chat-1').entries.length, 2, 'a chat is a place');
});

test('moving between items is not a step, and coming back finds the last one chosen', () => {
  let trail = walk('#everything');
  trail = ['one', 'two', 'three'].reduce(rememberItem, trail);
  assert.deepEqual(hashes(trail), ['today', 'everything'], 'J and K do not bury the place they came from');
  trail = visit(trail, '#settings');
  assert.equal(currentEntry(trail).item, null);
  trail = stepTrail(trail, -1);
  assert.equal(currentEntry(trail).item, 'three');
  trail = stepTrail(stepTrail(trail, -1), 1);
  assert.equal(currentEntry(trail).item, 'three');
});

test('arriving at a place by going there opens it fresh, even after being there before', () => {
  const trail = visit(visit(rememberItem(walk('#everything'), 'one'), '#saved'), '#everything');
  assert.equal(currentEntry(trail).item, null);
});

test("a place that's gone can't trap the Back arrow", () => {
  // Back onto a deleted chat sends the view on to the chat list. Pushing that would land here forever.
  let trail = walk('#agent/gone', '#agent');
  trail = stepTrail(trail, -1);
  trail = replaceVisit(trail, 'agent');
  assert.equal(currentEntry(trail).hash, 'agent');
  assert.deepEqual(hashes(trail), ['today', 'agent']);
  trail = stepTrail(trail, -1);
  assert.equal(currentEntry(trail).hash, 'today');
});

test('replacing keeps both directions, and leaves no arrow that goes nowhere', () => {
  let trail = stepTrail(walk('#saved', '#agent/gone', '#settings'), -1);
  trail = replaceVisit(trail, 'agent');
  assert.deepEqual(hashes(trail), ['today', 'saved', 'agent', 'settings']);
  assert.equal(currentEntry(trail).hash, 'agent');

  const beside = replaceVisit(walk('#agent', '#agent/gone'), 'agent');
  assert.deepEqual(hashes(beside), ['today', 'agent']);
  assert.equal(currentEntry(beside).hash, 'agent');

  const ahead = replaceVisit(stepTrail(walk('#agent/gone', '#agent', '#saved'), -2), 'agent');
  assert.deepEqual(hashes(ahead), ['today', 'agent', 'saved']);

  const alone = replaceVisit(startTrail('#agent/gone'), 'agent');
  assert.deepEqual(hashes(alone), ['agent']);
  assert.equal(alone.index, 0);
});

test('a window left open for weeks keeps a bounded trail that still walks', () => {
  let trail = startTrail('#today');
  for (let index = 0; index < 500; index += 1) trail = visit(trail, `#source/${index}`);
  assert.equal(trail.entries.length, 100);
  assert.equal(trail.index, 99);
  assert.equal(currentEntry(trail).hash, 'source/499');
  assert.equal(currentEntry(stepTrail(trail, -1)).hash, 'source/498');
});

test('a link to an item opens it there, once, and choosing another forgets that it was opened', async () => {
  const { openAt, openedItem } = await import('../ui/src/lib/history.ts');
  let trail = openAt(walk('#connection/youtube'), '#youtube', 'item-1');
  assert.deepEqual(hashes(trail), ['today', 'connection/youtube', 'youtube']);
  assert.equal(openedItem(trail), 'item-1');
  assert.equal(currentEntry(trail).item, 'item-1');
  assert.equal(visit(trail, '#youtube'), trail, 'the address change that follows is already where the trail is');
  trail = rememberItem(trail, 'item-2');
  assert.equal(openedItem(trail), null, 'once something is chosen there, coming back opens it without counting as a new click');
  assert.equal(currentEntry(trail).item, 'item-2');
  trail = stepTrail(stepTrail(trail, -1), 1);
  assert.equal(openedItem(trail), null);
  assert.equal(openedItem(walk('#saved')), null);
});
