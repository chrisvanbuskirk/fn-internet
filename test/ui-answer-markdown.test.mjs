import assert from 'node:assert/strict';
import test from 'node:test';
import { collectRenderedVerifiedUrls, parseAnswerBlocks, parseAnswerInline } from '../ui/src/lib/answer-markdown.ts';
import { safeLink } from '../ui/src/lib/links.ts';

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
      levels: [0, 1, 0],
    },
  ]);
});

test('says how deep a bullet sits, and which numbered item bullets belong under', () => {
  const read = lines => parseAnswerBlocks(lines.join('\n'));
  assert.deepEqual(read(['1. **First**', '   - a detail', '     - of a detail', '   - another', '2. **Second**']), [
    { type: 'ol', start: 1, items: ['**First**'] },
    { type: 'ul', items: ['a detail', 'of a detail', 'another'], levels: [1, 2, 1] },
    { type: 'ol', start: 2, items: ['**Second**'] },
  ]);
  assert.deepEqual(read(['  - evenly indented', '  - is not nested']), [{ type: 'ul', items: ['evenly indented', 'is not nested'] }]);
});

test('words indented under a list item stay with it', () => {
  const read = lines => parseAnswerBlocks(lines.join('\n'));
  assert.deepEqual(read(['1. **First**', '   Its words.', '', '   More of them.', '2. **Second**', '', 'After the list.']), [
    { type: 'ol', start: 1, items: ['**First**\nIts words.\nMore of them.', '**Second**'] },
    { type: 'paragraph', text: 'After the list.' },
  ]);
  assert.deepEqual(read(['- One', '  carried on', '- Two', 'Not indented.']), [
    { type: 'ul', items: ['One\ncarried on', 'Two'] },
    { type: 'paragraph', text: 'Not indented.' },
  ]);
});

test('verified link parsing handles balanced parens, underscores inside URLs, bold labels, and leaves unverified links and images literal', () => {
  const verified = new Set([
    'https://en.wikipedia.org/wiki/Kwanzaa_(holiday)',
    'https://example.org/a/_special_/more',
    'https://example.org/bold-story',
  ]);
  const opts = {
    matchLinkTarget: target => {
      const safe = safeLink(target);
      return safe && verified.has(safe) ? { kind: 'web', target: safe } : null;
    },
    matchBareUrl: candidate => {
      const safe = safeLink(candidate);
      return safe && verified.has(safe) ? safe : null;
    },
  };

  assert.deepEqual(
    parseAnswerInline('[Wiki](https://en.wikipedia.org/wiki/Kwanzaa_(holiday)) and [**Bold**](https://example.org/bold-story)', 0, opts),
    [
      { type: 'link', kind: 'web', target: 'https://en.wikipedia.org/wiki/Kwanzaa_(holiday)', children: [{ type: 'text', text: 'Wiki' }] },
      { type: 'text', text: ' and ' },
      { type: 'link', kind: 'web', target: 'https://example.org/bold-story', children: [{ type: 'strong', children: [{ type: 'text', text: 'Bold' }] }] },
    ],
  );

  // Underscores inside both verified and unverified URLs never trigger italic emphasis.
  assert.deepEqual(
    parseAnswerInline('Verified https://example.org/a/_special_/more and unverified https://evil.example/a/_b_/c.', 0, opts),
    [
      { type: 'text', text: 'Verified ' },
      { type: 'url', url: 'https://example.org/a/_special_/more', text: 'https://example.org/a/_special_/more' },
      { type: 'text', text: ' and unverified https://evil.example/a/_b_/c.' },
    ],
  );

  // Image syntax with a verified URL still stays literal text (never an interactive link).
  assert.deepEqual(
    parseAnswerInline('![img](https://example.org/bold-story)', 0, opts),
    [{ type: 'text', text: '![img](https://example.org/bold-story)' }],
  );

  const rendered = collectRenderedVerifiedUrls(
    'See [Wiki](https://en.wikipedia.org/wiki/Kwanzaa_(holiday)) and https://example.org/a/_special_/more.\n```\nhttps://example.org/bold-story',
    verified,
    safeLink,
  );
  assert.deepEqual([...rendered].sort(), [
    'https://en.wikipedia.org/wiki/Kwanzaa_(holiday)',
    'https://example.org/a/_special_/more',
  ]);

  // Optional Markdown link titles and uppercase bare HTTPS URLs parse and collect cleanly.
  assert.deepEqual(
    parseAnswerInline('[Story](https://example.org/bold-story "Optional Title")', 0, opts),
    [{ type: 'link', kind: 'web', target: 'https://example.org/bold-story', children: [{ type: 'text', text: 'Story' }] }],
  );
  const upperCollected = collectRenderedVerifiedUrls('See HTTPS://example.org/bold-story now.', verified, safeLink);
  assert.deepEqual([...upperCollected], ['https://example.org/bold-story']);

  // A verified URL used only as the label of a citation link is NOT counted as a rendered web link.
  const citeLabelCollected = collectRenderedVerifiedUrls(
    'Read [https://example.org/bold-story](item:11111111)',
    verified,
    safeLink,
    target => (target === 'item:11111111' ? '11111111' : null),
  );
  assert.deepEqual([...citeLabelCollected], []);
});
