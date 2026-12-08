import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TEXT_SIZE, TEXT_SIZES, applyTextSize, onTextSize, stepTextSize, storedTextSize, textSize, textSizeKey } from '../ui/src/lib/text-size.ts';

test('text size steps through fixed sizes and stops at either end', () => {
  assert.equal(stepTextSize(100, 1), 110);
  assert.equal(stepTextSize(110, 1), 125);
  assert.equal(stepTextSize(100, -1), 90);
  assert.equal(stepTextSize(TEXT_SIZES.at(-1), 1), TEXT_SIZES.at(-1));
  assert.equal(stepTextSize(TEXT_SIZES[0], -1), TEXT_SIZES[0]);
  // Every size can be reached from the usual one, and comes back to it.
  let size = DEFAULT_TEXT_SIZE;
  for (let presses = 0; presses < 20; presses += 1) size = stepTextSize(size, 1);
  for (let presses = 0; presses < 5; presses += 1) size = stepTextSize(size, -1);
  assert.equal(size, DEFAULT_TEXT_SIZE);
});

test('the plus and minus keys change it, with or without Shift, and nothing else does', () => {
  assert.deepEqual(['+', '=', '-', '_'].map(textSizeKey), [1, 1, -1, -1]);
  for (const key of ['0', 'r', 'ArrowUp', '', '1']) assert.equal(textSizeKey(key), null, key);
});

test('whatever applies a size hears each change, and a size that was never chosen is the usual one', t => {
  // No window here, so nothing was remembered.
  assert.equal(storedTextSize(), DEFAULT_TEXT_SIZE);
  const heard = [];
  const stop = onTextSize(size => heard.push(size));
  t.after(() => { stop(); applyTextSize(DEFAULT_TEXT_SIZE); });
  applyTextSize(150);
  assert.equal(textSize(), 150);
  stop();
  applyTextSize(80);
  assert.deepEqual(heard, [150]);
});

test('only the app\'s own webview may zoom, and zoom is the only thing it may do to a webview', async () => {
  const { readFileSync } = await import('node:fs');
  const capabilities = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  // Named by webview, never by window, so the page pane inside the same window gets nothing.
  assert.deepEqual(capabilities.webviews, ['main']);
  assert.equal(capabilities.windows, undefined);
  assert.deepEqual(capabilities.permissions.filter(permission => permission.startsWith('core:webview:')), ['core:webview:allow-set-webview-zoom']);
});
