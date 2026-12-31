import assert from 'node:assert/strict';
import test from 'node:test';
import { leadingLabel, pieces, sourceLine } from '../ui/src/lib/answer-layout.ts';
import { parseAnswerInline } from '../ui/src/lib/answer-markdown.ts';

const titles = { a: 'Lamp makers agree on a standard', b: 'The year in lamps' };
/** Reads `p` as a reference still being looked up, and anything else unnamed as one the core didn't verify. */
const titleOf = ref => titles[ref.id] ?? (ref.id === 'p' ? null : undefined);
const read = (text, lead) => pieces(text, titleOf, lead).map(piece => typeof piece === 'string' ? piece : `<${piece.as} ${piece.ref.id}>`).join('');

test('a reference that backs up the words before it needs only its source', () => {
  assert.equal(read('Sales rose (item:a).'), 'Sales rose <source a>.');
  assert.equal(read('Sales rose. item:a'), 'Sales rose. <source a>');
  assert.equal(read('Sales rose. (item:a, item:b) Then they fell.'), 'Sales rose. <source a> <source b> Then they fell.');
  assert.equal(read('Sales rose. item:a, item:b.'), 'Sales rose. <source a> <source b>', 'one full stop is enough');
  assert.equal(read(' item:a', 'A bold sentence.'), ' <source a>', 'the words before it can be in bold');
});

test('a reference that is what the sentence is about keeps its title', () => {
  assert.equal(read('Start with item:a, which explains it.'), 'Start with <title a>, which explains it.');
  assert.equal(read('item:a'), '<title a>');
  assert.equal(read('item:a: worth an hour'), '<title a>: worth an hour');
  assert.equal(read('Two to open: item:a and item:b.'), 'Two to open: <title a> and <title b>.');
});

test('a title written out before its reference becomes the link, so it is not said twice', () => {
  assert.equal(read('Lamp makers agree on a standard (item:a) came first.'), '<title a> came first.');
  assert.equal(read('First: Lamp makers agree on a standard item:a'), 'First: <title a>');
  assert.equal(read('“Lamp makers agree on a standard” (item:a)'), '<title a>');
});

test('a reference the core did not verify stays as it was written, and one still being looked up holds its place', () => {
  assert.equal(read('Sales rose (item:unknown).'), 'Sales rose (item:unknown).');
  assert.equal(read('Sales rose. (item:unknown, item:a)'), 'Sales rose. (item:unknown, <title a>)');
  assert.equal(read('Sales rose (item:p).'), 'Sales rose <source p>.');
});

test('a line of sources is told apart from a line about them', () => {
  const line = text => sourceLine(parseAnswerInline(text));
  assert.deepEqual(line('**Sources:** item:a, item:b'), { label: 'Sources:', sources: [{ type: 'text', text: 'item:a' }, { type: 'text', text: 'item:b' }] });
  assert.equal(line('Source: item:a').label, 'Source:');
  assert.equal(line('**Read more**: item:a and item:b').sources.length, 2);
  assert.equal(line('**Analysis:** item:a'), null, 'under any other label the title is the content');
  assert.equal(line('**Sources:** mostly item:a'), null);
  assert.equal(line('**Sources:**'), null);
});

test('a label is short, bold, opens the line, and ends in a colon', () => {
  const label = text => leadingLabel(parseAnswerInline(text))?.label ?? null;
  assert.equal(label('**Why it matters:** it is cheap.'), 'Why it matters:');
  assert.equal(label('**Why it matters**: it is cheap.'), 'Why it matters:');
  assert.equal(label('**Lamps** are cheap.'), null);
  assert.equal(label('It is **cheap:** really.'), null);
  assert.equal(label('**A whole sentence that happens to be bold and ends in one:** yes.'), null);
});
