import test from 'node:test';
import assert from 'node:assert/strict';
import { besideAfter, showsPage } from '../ui/src/lib/page-beside.ts';

test('a page opens in the pane of the item it came from', () => {
  const { state, closePage } = besideAfter(null, { type: 'opened', itemId: 'a' });
  assert.deepEqual(state, { itemId: 'a' });
  assert.equal(closePage, false);
  assert.equal(showsPage(state, 'a'), true);
  assert.equal(showsPage(state, 'b'), false, 'another item shows itself, not the page');
  assert.equal(showsPage(null, 'a'), false);
  assert.equal(showsPage(state, undefined), false);
});

test('choosing another item closes the page, and choosing the same one keeps it', () => {
  const open = { itemId: 'a' };
  assert.deepEqual(besideAfter(open, { type: 'chose', itemId: 'b' }), { state: null, closePage: true });
  assert.deepEqual(besideAfter(open, { type: 'chose', itemId: 'a' }), { state: open, closePage: false });
  assert.deepEqual(besideAfter(null, { type: 'chose', itemId: 'b' }), { state: null, closePage: false }, 'nothing to close');
});

test('closing goes back to the item, and closes the page only once', () => {
  assert.deepEqual(besideAfter({ itemId: 'a' }, { type: 'closed' }), { state: null, closePage: true });
  assert.deepEqual(besideAfter(null, { type: 'closed' }), { state: null, closePage: false });
});

test('opening another page from the same item replaces the one there', () => {
  assert.deepEqual(besideAfter({ itemId: 'a' }, { type: 'opened', itemId: 'a' }), { state: { itemId: 'a' }, closePage: false });
});
