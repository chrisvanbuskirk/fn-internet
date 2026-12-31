import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAnswerBlocks } from '../ui/src/lib/answer-markdown.ts';
import { drawable, paceStep, wordEnd } from '../ui/src/lib/answer-stream.ts';

/** Plays bursts of characters at 60 frames a second and records where the words had got to in each frame. */
function play(lengthAt, ms, finished = () => false) {
  let pace = { at: 0, speed: 0 };
  const seen = [];
  for (let time = 16; time <= ms; time += 16) {
    pace = paceStep(pace, lengthAt(time), 16, finished(time));
    seen.push(pace.at);
  }
  return seen;
}

test('words sent in bursts come out at an even pace', () => {
  const seen = play(time => 150 * (1 + Math.floor(time / 500)), 4_000);
  const steps = seen.slice(30).map((at, index) => at - seen[index + 29]);
  assert.ok(Math.max(...steps) < 12, `no frame drops a clump of words (${Math.max(...steps)})`);
  assert.ok(Math.min(...steps) > 0, 'and none stands still');
  assert.ok(150 * 8 - seen.at(-1) < 260, 'and it stays close behind the agent');
});

test('a long wait is caught up, and a finished answer is out at once', () => {
  const seen = play(() => 4_000, 2_600);
  assert.equal(Math.round(seen.at(-1) / 100), 40);
  const ended = play(() => 600, 700, () => true);
  assert.equal(ended.at(-1), 600);
  assert.deepEqual(paceStep({ at: 10, speed: 5 }, 4, 16, false), { at: 4, speed: 5 }, 'an answer that got shorter is not overrun');
});

test('only whole words appear', () => {
  assert.equal(wordEnd('one two thr', 5, false), 4);
  assert.equal(wordEnd('one two thr', 11, false), 8, 'the last one may still be growing');
  assert.equal(wordEnd('one two three', 13, true), 13);
  assert.equal(wordEnd('one', 1, false), 0);
});

test('a mark that is not finished never shows', () => {
  for (const [written, drawn] of [
    ['It was **very lo', 'It was **very lo**'],
    ['It was **', 'It was '],
    ['It was **bold*', 'It was **bold**'],
    ['use `npm te', 'use `npm te`'],
    ['See [The ye', 'See '],
    ['See [The year](https://exa', 'See '],
    ['See [The year](https://example.com)', 'See [The year](https://example.com)'],
    ['It rose (item:abc', 'It rose '],
    ['It rose (item:abc, ', 'It rose '],
    ['Words\n- ', 'Words'],
    ['Words\n## ', 'Words'],
    ['Words\n- **Why it', 'Words'],
    ['Words\n- **Why it matters:** ', 'Words\n- **Why it matters:** '],
    ['Words\n| A | B |', 'Words'],
    ['Words\n| A | B |\n|---|---|\n| 1 ', 'Words\n| A | B |\n|---|---|\n| 1 '],
    ['```\n**not bold', '```\n**not bold'],
    ['2 * 3 is six', '2 * 3 is six'],
  ]) assert.equal(drawable(written), drawn, JSON.stringify(written));
});

test('a block keeps its kind while it is written', () => {
  const answer = 'Two things.\n\n## First\n\n- **What happened:** it rose (item:a).\n- **Sources:** item:a, item:b\n\n1. **One** thing\n   - and *this*\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nThe `end`.';
  const whole = parseAnswerBlocks(answer).map(block => block.type);
  for (let at = 1; at <= answer.length; at += 1) {
    const kinds = parseAnswerBlocks(drawable(answer.slice(0, wordEnd(answer.slice(0, at), at, false)))).map(block => block.type);
    assert.deepEqual(kinds, whole.slice(0, kinds.length), JSON.stringify(answer.slice(Math.max(0, at - 30), at)));
  }
});
