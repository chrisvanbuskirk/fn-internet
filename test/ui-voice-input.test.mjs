import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { clock, insertSpoken, nothingHeard } from '../ui/src/lib/voice-text.ts';

test('spoken words go where the caret is, with a space only where words would run together', () => {
  assert.deepEqual(insertSpoken('', 0, 0, ' What changed today? ', 2000), { value: 'What changed today?', caret: 19 });
  assert.deepEqual(insertSpoken('Summarize', 9, 9, 'the podcasts', 2000), { value: 'Summarize the podcasts', caret: 22 });
  assert.deepEqual(insertSpoken('Summarize ', 10, 10, 'the podcasts', 2000), { value: 'Summarize the podcasts', caret: 22 });
  // In the middle: a space before the next word, none before punctuation.
  assert.deepEqual(insertSpoken('Show me news', 8, 8, 'the', 2000), { value: 'Show me the news', caret: 11 });
  assert.deepEqual(insertSpoken('Show me?', 7, 7, 'everything', 2000), { value: 'Show me everything?', caret: 18 });
  // A selection is replaced, as typing would.
  assert.deepEqual(insertSpoken('Show me old news', 8, 11, 'new', 2000), { value: 'Show me new news', caret: 11 });
  // Whisper's line breaks and runs of spaces become single spaces.
  assert.equal(insertSpoken('', 0, 0, 'one\n two   three', 2000).value, 'one two three');
  // Positions past the end, or backwards, can't throw words away.
  assert.equal(insertSpoken('abc', 99, 1, 'd', 2000).value, 'abc d');
});

test('words that would go past the box\'s limit stop at a word\'s end, and nothing is lost from what was typed', () => {
  const typed = 'x'.repeat(1990);
  const placed = insertSpoken(typed, 1990, 1990, 'one two three four five', 2000);
  assert.equal(placed.value, `${typed} one two`);
  assert.ok(placed.value.length <= 2000);
  assert.deepEqual(insertSpoken('x'.repeat(2000), 2000, 2000, 'more', 2000), { value: 'x'.repeat(2000), caret: 2000 });
  assert.equal(insertSpoken('', 0, 0, 'Supercalifragilistic', 5).value, 'Super');
});

test('nothing heard says why, and points a Mac to its microphone setting', () => {
  assert.equal(nothingHeard({ text: 'hello', heard: 'speech' }, true), null);
  assert.match(nothingHeard({ text: '', heard: 'silent' }, true), /System Settings, Privacy & Security, Microphone/);
  assert.doesNotMatch(nothingHeard({ text: '', heard: 'silent' }, false), /System Settings/);
  assert.match(nothingHeard({ text: '', heard: 'quiet' }, false), /too quiet/);
  assert.match(nothingHeard({ text: '  ', heard: 'speech' }, false), /didn’t catch/);
});

test('the timer reads minutes and seconds', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(7.9), '0:07');
  assert.equal(clock(119.5), '1:59');
  assert.equal(clock(-3), '0:00');
});

test('the window can start, stop, and cancel voice input, and nothing else can', async () => {
  const build = await readFile(new URL('../src-tauri/build.rs', import.meta.url), 'utf8');
  const capability = JSON.parse(await readFile(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  for (const command of ['voice_status', 'voice_start', 'voice_stop', 'voice_cancel']) {
    assert.match(build, new RegExp(`"${command}"`));
    assert.ok(capability.permissions.includes(`allow-${command.replaceAll('_', '-')}`), command);
  }
  assert.deepEqual(capability.webviews, ['main']);
});
