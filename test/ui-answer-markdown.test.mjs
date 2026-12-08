import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAnswerBlocks, parseAnswerInline } from '../ui/src/lib/answer-markdown.ts';

test('parses paragraphs, headings, lists, blockquotes, fenced code, and rules', () => {
  const md = [
    '## Saints sites',
    '',
    'These Saints sites are worth adding.',
    '',
    '- **New Orleans Saints**, the team site, at neworleanssaints.com',
    '- **NOLA.com Saints**, Times-Picayune coverage',
    '',
    '1. First step',
    '2. Second step',
    '',
    '> Quoted line',
    '',
    '```json',
    '{"ok": true}',
    '```',
    '',
    '---',
  ].join('\n');

  assert.deepEqual(parseAnswerBlocks(md), [
    { type: 'heading', level: 2, text: 'Saints sites' },
    { type: 'paragraph', text: 'These Saints sites are worth adding.' },
    {
      type: 'ul',
      items: [
        '**New Orleans Saints**, the team site, at neworleanssaints.com',
        '**NOLA.com Saints**, Times-Picayune coverage',
      ],
    },
    { type: 'ol', items: ['First step', 'Second step'] },
    { type: 'quote', lines: ['Quoted line'] },
    { type: 'code', text: '{"ok": true}' },
    { type: 'hr' },
  ]);
});

test('parses inline bold, italic, strikethrough, and code while preserving snake_case and unclosed streaming markers', () => {
  assert.deepEqual(parseAnswerInline('**New Orleans Saints**, *live* `rss` and ~~old~~'), [
    { type: 'strong', children: [{ type: 'text', text: 'New Orleans Saints' }] },
    { type: 'text', text: ', ' },
    { type: 'em', children: [{ type: 'text', text: 'live' }] },
    { type: 'text', text: ' ' },
    { type: 'code', text: 'rss' },
    { type: 'text', text: ' and ' },
    { type: 'del', children: [{ type: 'text', text: 'old' }] },
  ]);

  assert.deepEqual(parseAnswerInline('Keep library_research and foo__bar__baz literal, plus 2 * 3 * 4'), [
    { type: 'text', text: 'Keep library_research and foo__bar__baz literal, plus 2 * 3 * 4' },
  ]);

  assert.deepEqual(parseAnswerInline('Streaming **unclosed bold'), [
    { type: 'text', text: 'Streaming **unclosed bold' },
  ]);
});

test('never creates links, images, or HTML from Markdown syntax', () => {
  const hostile = 'See [click](https://evil.example) and ![pixel](https://evil.example/p.png) and <img src=x onerror=alert(1)>';
  assert.deepEqual(parseAnswerInline(hostile), [{ type: 'text', text: hostile }]);

  const nested = parseAnswerInline('**outer *inner* `item:abc`**');
  assert.deepEqual(nested, [
    {
      type: 'strong',
      children: [
        { type: 'text', text: 'outer ' },
        { type: 'em', children: [{ type: 'text', text: 'inner' }] },
        { type: 'text', text: ' ' },
        { type: 'code', text: 'item:abc' },
      ],
    },
  ]);
});
