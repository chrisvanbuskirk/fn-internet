import test from 'node:test';
import assert from 'node:assert/strict';
import { arrowStep, arrowsNow, placeName, samePress } from '../ui/src/lib/arrows.ts';

const page = (history = {}) => ({ url: 'https://example.com/a', error: null, canGoBack: false, canGoForward: false, ...history });
const browser = {};
const beside = { leave: () => {}, leaveTo: 'article' };

test('with no page, the arrows move between places and say where they go', () => {
  const arrows = arrowsNow(null, null, 'Agent', null);
  assert.deepEqual(arrows.back, { on: true, title: 'Back to Agent (⌘[)' });
  assert.deepEqual(arrows.forward, { on: false, title: 'Forward (⌘])' });
  assert.deepEqual(arrowsNow(page({ canGoBack: true }), null, null, null).back, { on: false, title: 'Back (⌘[)' }, 'a page nothing holds is not theirs to move');
});

test('in Browser, the page goes first, then where it was opened', () => {
  assert.equal(arrowsNow(page({ canGoBack: true, canGoForward: true }), browser, 'Agent', 'Saved').back.title, 'Back to the previous page (⌘[)');
  assert.equal(arrowsNow(page({ canGoBack: true, canGoForward: true }), browser, 'Agent', 'Saved').forward.title, 'Forward to the next page (⌘])');
  const first = arrowsNow(page(), browser, 'Agent', 'Saved');
  assert.deepEqual(first.back, { on: true, title: 'Back to Agent (⌘[)' });
  assert.deepEqual(first.forward, { on: true, title: 'Forward to Saved (⌘])' });
  assert.equal(arrowsNow(page(), browser, null, null).back.on, false, 'a first page opened straight away has nowhere to go');
  assert.equal(arrowsNow({ ...page(), url: null }, browser, 'Agent', null).back.title, 'Back to Agent (⌘[)', 'with no page open, only places');
});

test('beside an item, Back from the first page closes it and shows the item again', () => {
  assert.deepEqual(arrowsNow(page(), beside, 'Today', null).back, { on: true, title: 'Back to the article (⌘[)' });
  assert.equal(arrowsNow(page({ canGoBack: true }), beside, 'Today', null).back.title, 'Back to the previous page (⌘[)');
  assert.equal(arrowsNow(page(), beside, 'Today', null).forward.on, false, 'with nothing ahead and no place after, Forward is off');
});

test('a page that could not load can still go back to the one before it', () => {
  assert.equal(arrowsNow(page({ error: { kind: 'load' } }), browser, null, null).back.on, true);
});

test('an arrow asks the shell to move the page, and goes on when it can not', async () => {
  const asked = [];
  const moves = answer => async by => { asked.push(by); return answer; };
  assert.equal(await arrowStep(-1, null, moves(true)), 'place', 'no page held: the shell is not asked');
  assert.deepEqual(asked, []);
  assert.equal(await arrowStep(-1, browser, moves(true)), 'page');
  assert.equal(await arrowStep(-1, browser, moves(false)), 'place');
  assert.equal(await arrowStep(1, browser, moves(false)), 'place');
  assert.equal(await arrowStep(-1, beside, moves(false)), 'leave');
  assert.equal(await arrowStep(1, beside, moves(false)), 'place', 'only Back leaves the page for its item');
  assert.equal(await arrowStep(-1, beside, async () => { throw new Error('gone'); }), 'leave', 'a shell that fails to answer counts as a page that can not move');
  assert.deepEqual(asked, [-1, -1, 1, -1, 1]);
});

test('places are named as the sidebar names them', () => {
  const sources = [{ id: 's1', name: 'The Verge' }];
  assert.equal(placeName('#agent/c1', sources), 'Agent');
  assert.equal(placeName('', sources), 'Today');
  assert.equal(placeName('#source/s1', sources), 'The Verge');
  assert.equal(placeName('#folder/Tech', sources), 'Tech');
  assert.equal(placeName('#settings/agent', sources), 'Settings');
  assert.equal(placeName('#bluesky', sources), 'People');
});

test('a menu press straight after a key the window took is the same press', () => {
  assert.equal(samePress(1000, 1100), true);
  assert.equal(samePress(1000, 1500), false);
  assert.equal(samePress(1000, 900), false);
});
