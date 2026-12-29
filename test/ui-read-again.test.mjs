import assert from 'node:assert/strict';
import test from 'node:test';
import { itemsChanged, onItemsChanged } from '../ui/src/lib/live-turn.ts';
import { MOST_READ_AGAIN, readAgain } from '../ui/src/lib/read-again.ts';

const item = (id, marks = {}) => ({ id, read: false, saved: false, ...marks });

test('after the agent saves the open item or fetches full text, only what the library says differently is handed over', async () => {
  const stored = { open: item('open', { saved: true }), same: item('same'), fetched: item('fetched', { hasText: true, textWhole: true }) };
  const asked = [], changed = [];
  // Real API items omit false text flags; newly fetched full text must still register as a change.
  await readAgain([item('open'), item('open'), item('same'), item('fetched'), item('gone')], async id => {
    asked.push(id);
    if (!stored[id]) throw new Error('Item not found.');
    return stored[id];
  }, updated => changed.push(updated.id));
  assert.deepEqual(asked, ['open', 'same', 'fetched', 'gone'], 'the open item comes first, and each is read once');
  assert.deepEqual(changed.sort(), ['fetched', 'open'], 'one that is the same or gone changes nothing');
});

test('Home summaryOnly items know only whether an item is read and saved, and nothing else counts as a change there', async () => {
  const changed = [];
  await readAgain(
    [{ id: 'a', read: false, saved: false, summaryOnly: true }, { id: 'b', read: false, saved: false, summaryOnly: true }],
    async id => item(id, id === 'a' ? { hasText: true } : { read: true }),
    updated => changed.push(updated.id),
  );
  assert.deepEqual(changed, ['b']);
});

test('deduping preserves the full open item when followed by a Home summaryOnly entry', async () => {
  const changed = [];
  await readAgain(
    [item('open'), { id: 'open', read: false, saved: false, summaryOnly: true }],
    async id => item(id, { hasText: true, textWhole: true }),
    updated => changed.push(updated.id),
  );
  assert.deepEqual(changed, ['open']);
});

test('a long list is read again only so far, and a view that has gone hears nothing', async () => {
  let asked = 0;
  await readAgain(Array.from({ length: MOST_READ_AGAIN + 50 }, (_, index) => item(String(index))), async id => { asked += 1; return item(id); }, () => assert.fail('nothing changed'));
  assert.equal(asked, MOST_READ_AGAIN);
  let there = true;
  await readAgain([item('a')], async id => { there = false; return item(id, { saved: true }); }, () => assert.fail('the view had gone'), () => there);
});

test('a view hears that items changed until it stops listening', () => {
  let heard = 0;
  const stop = onItemsChanged(() => { heard += 1; });
  itemsChanged();
  stop();
  itemsChanged();
  assert.equal(heard, 1);
});
