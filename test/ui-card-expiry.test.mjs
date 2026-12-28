import assert from 'node:assert/strict';
import test from 'node:test';
import { ranOut, runsOut } from '../ui/src/lib/card-expiry.ts';

const at = (day, hour, minute = 0) => new Date(2026, 5, day, hour, minute).getTime();
const iso = value => new Date(value).toISOString();

test('a card that runs out today says when, and one with days left does not', () => {
  assert.match(runsOut(iso(at(10, 8, 4)), at(10, 7, 4)), /^Runs out at 0?8:04/);
  assert.equal(runsOut(iso(at(17, 7)), at(10, 7)), null);
  assert.equal(runsOut(iso(at(10, 7)), at(10, 7)), null, 'one that has run out has nothing left to say');
  assert.equal(runsOut('not a time', at(10, 7)), null);
});

test('a card that runs out after midnight names the day', () => {
  const words = runsOut(iso(at(11, 0, 30)), at(10, 23, 30));
  assert.match(words, /^Runs out .*11/);
  assert.doesNotMatch(words, /^Runs out at/);
});

test('a card has run out from the moment its time comes', () => {
  assert.equal(ranOut(iso(at(10, 8)), at(10, 7, 59)), false);
  assert.equal(ranOut(iso(at(10, 8)), at(10, 8)), true);
});
