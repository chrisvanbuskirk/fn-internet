// What the window takes from Home's frame. A page can put an invisible button over anything.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { askOnHome, MORE_BATCHES, MORE_GAP_MS, moreWait, picturesIn, readFrameMessage, takeAskOnHome } from '../ui/src/lib/home-frame.ts';

const items = [{ id: 'a', saved: false }, { id: 'b', saved: true }];

test('a click on the page can save, and never unsave', () => {
  assert.deepEqual(readFrameMessage({ type: 'save', item: 'a' }, items), { kind: 'save', id: 'a' });
  assert.deepEqual(readFrameMessage({ type: 'save', item: 'b' }, items), { kind: 'open', id: 'b' }, 'it opens, where a person can see what they are changing');
});

test('only items on the page count', () => {
  assert.equal(readFrameMessage({ type: 'save', item: 'nope' }, items), null);
  assert.equal(readFrameMessage({ type: 'open', item: 'nope' }, items), null);
  assert.equal(readFrameMessage({ type: 'open', item: ['a'] }, items), null);
  assert.equal(readFrameMessage({ type: 'open', item: { toString: () => 'a' } }, items), null);
  assert.deepEqual(readFrameMessage({ type: 'open', item: 'b' }, items), { kind: 'open', id: 'b' });
});

test('nothing else gets through', () => {
  for (const message of [null, undefined, 5, 'save', [], {}, { type: 'unsave', item: 'b' }, { type: 'patch', item: 'a', saved: false }, { type: 'key' }, { type: 'key', key: 5 }]) {
    assert.equal(readFrameMessage(message, items), null, JSON.stringify(message));
  }
  assert.deepEqual(readFrameMessage({ type: 'key', key: 'm' }, items), { kind: 'key', key: 'm', command: false });
  assert.deepEqual(readFrameMessage({ type: 'key', key: 'r', command: true }, items), { kind: 'key', key: 'r', command: true });
  assert.deepEqual(readFrameMessage({ type: 'key', key: 'r', command: 'yes' }, items), { kind: 'key', key: 'r', command: false });
});

test('how a draw went', () => {
  assert.deepEqual(readFrameMessage({ type: 'rendered', hiddenSources: 0 }, items), { kind: 'rendered', refused: null, turn: null, added: false });
  assert.deepEqual(readFrameMessage({ type: 'rendered', hiddenSources: 2 }, items), { kind: 'rendered', refused: 'hidden-source', turn: null, added: false });
  assert.deepEqual(readFrameMessage({ type: 'rendered', hiddenSources: 0, noStyles: true }, items), { kind: 'rendered', refused: 'build-failed', turn: null, added: false }, 'a webview that can only put a stylesheet in the page gets no page');
  assert.deepEqual(readFrameMessage({ type: 'rendered', hiddenSources: 1, turn: 3, added: true }, items), { kind: 'rendered', refused: 'hidden-source', turn: 3, added: true }, 'what a page added as it was scrolled is held to the same');
  assert.deepEqual(readFrameMessage({ type: 'rendered', turn: '3', added: 'yes' }, items), { kind: 'rendered', refused: null, turn: null, added: false });
});

test('asking for more carries nothing but which draw asked', () => {
  assert.deepEqual(readFrameMessage({ type: 'more' }, items), { kind: 'more', turn: null });
  assert.deepEqual(readFrameMessage({ type: 'more', turn: 4, item: 'a', tree: [{ t: 'p' }], after: 90 }, items), { kind: 'more', turn: 4 });
  assert.deepEqual(readFrameMessage({ type: 'more', turn: 1.5 }, items), { kind: 'more', turn: null });
});

test('a page can ask for more at once, every time, and still gets one batch at a time, a second apart, and an end', () => {
  const state = { next: 20, last: false, inFlight: false, batches: 1, at: 10_000 };
  assert.equal(moreWait(null, 0), null);
  assert.equal(moreWait(state, 10_000), MORE_GAP_MS);
  assert.equal(moreWait(state, 10_400), MORE_GAP_MS - 400);
  assert.equal(moreWait(state, 99_000), 0);
  assert.equal(moreWait({ ...state, inFlight: true }, 99_000), null);
  assert.equal(moreWait({ ...state, last: true }, 99_000), null);
  assert.equal(moreWait({ ...state, batches: MORE_BATCHES }, 99_000), null);
});

test('pictures are asked for in the page\'s own order, once each', () => {
  const tree = [{ t: 'div', c: [{ t: 'img', image: 'b' }, 'text', { t: 'p', c: [{ t: 'img', image: 'a' }, { t: 'img', image: 'b' }] }] }, { t: 'img', image: 'c' }];
  assert.deepEqual([...picturesIn(tree)], ['b', 'a', 'c']);
});

test('Remix opens Home ready to ask, once', () => {
  assert.equal(takeAskOnHome(), false);
  askOnHome();
  assert.equal(takeAskOnHome(), true);
  assert.equal(takeAskOnHome(), false, 'and coming back to Home later doesn\'t take the keyboard');
});

test('Home has one menu, for its designs, and an open item has the only Ask field', () => {
  const home = readFileSync(new URL('../ui/src/views/Home.tsx', import.meta.url), 'utf8');
  assert.deepEqual([...home.matchAll(/<select aria-label="([^"]+)"/g)].map(match => match[1]), ['Design'], 'themes and written pages are in Settings');
  assert.equal([...home.matchAll(/<select/g)].length, 1);
  const fields = [...home.matchAll(/<AskField /g)];
  assert.equal(fields.length, 2, 'the item\'s, and Home\'s');
  assert.match(home, /<div hidden=\{open !== null\}>\s*<AskField ref=\{askField\}/, 'Home\'s waits, with its draft, while an item is open');
});
