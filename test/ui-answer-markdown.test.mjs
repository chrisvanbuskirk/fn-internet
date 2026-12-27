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
    { type: 'ol', start: 1, items: ['First step', 'Second step'] },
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

test('parses GFM pipe tables and leaves non-tables as paragraphs', () => {
  const md = [
    '| Source | Type | Unread / Total | Read rate |',
    '|---|---|---:|---|',
    '| Bloomberg News | Bluesky | 323 / 324 | 0% |',
    '| Hacker News | RSS | 322 / 323 | 0% |',
    '',
    'After table.',
  ].join('\n');

  assert.deepEqual(parseAnswerBlocks(md), [
    {
      type: 'table',
      headers: ['Source', 'Type', 'Unread / Total', 'Read rate'],
      rows: [
        ['Bloomberg News', 'Bluesky', '323 / 324', '0%'],
        ['Hacker News', 'RSS', '322 / 323', '0%'],
      ],
    },
    { type: 'paragraph', text: 'After table.' },
  ]);

  assert.deepEqual(parseAnswerBlocks('| Not a table |\njust text'), [
    { type: 'paragraph', text: '| Not a table |\njust text' },
  ]);
});

test('preserves starting index on blank-line-separated numbered lists', () => {
  const md = [
    '1. First result',
    'https://example.com/1',
    '',
    '2. Second result',
    'https://example.com/2',
    '',
    '3. Third result',
  ].join('\n');

  assert.deepEqual(parseAnswerBlocks(md), [
    { type: 'ol', start: 1, items: ['First result'] },
    { type: 'paragraph', text: 'https://example.com/1' },
    { type: 'ol', start: 2, items: ['Second result'] },
    { type: 'paragraph', text: 'https://example.com/2' },
    { type: 'ol', start: 3, items: ['Third result'] },
  ]);
});

test('keeps indented sub-bullets inside unordered lists instead of literal asterisk paragraphs', () => {
  const md = [
    '* **AP News**: Headline one',
    '    * Detail under item one',
    '* **Axios**: Headline two',
  ].join('\n');

  assert.deepEqual(parseAnswerBlocks(md), [
    {
      type: 'ul',
      items: [
        '**AP News**: Headline one',
        'Detail under item one',
        '**Axios**: Headline two',
      ],
    },
  ]);
});
