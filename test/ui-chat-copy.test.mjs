import assert from 'node:assert/strict';
import test from 'node:test';
import { answerCopy, chatCopy, markdownText } from '../ui/src/lib/chat-copy.ts';

const cited = { id: 'a1', title: 'Repair cafés are back', sourceName: 'Slow Rivers', url: 'https://example.com/repair' };
const answer = { role: 'assistant', text: 'Start with item:a1, then rest.', citations: [cited] };

test('an answer copies as it reads, with what it cites listed after it', () => {
  assert.equal(answerCopy(answer), 'Start with Repair cafés are back, then rest.\n\nSources:\n- Repair cafés are back (Slow Rivers): https://example.com/repair');
  assert.equal(answerCopy({ ...answer, citations: [] }), 'Start with item:a1, then rest.', 'a citation it has no record of stays as written, as it does on screen');
  assert.equal(answerCopy({ ...answer, text: 'Twice: item:a1 and item:a1.' }).match(/Repair/g).length, 3, 'listed once, however often it is cited');
});

test('copied podcast citations preserve each checked time and leave unknown references alone', () => {
  const message = { role: 'assistant', text: 'item:a1@0 and item:a1@04.50. Again item:a1@4.5. Unknown item:a1@6.',
    citations: [{ ...cited, seconds: 0 }, { ...cited, seconds: 4.5 }] };
  const words = answerCopy(message);
  assert.match(words, /Repair cafés are back · 0:00 and Repair cafés are back · 0:04\./);
  assert.match(words, /Unknown item:a1@6\./);
  assert.equal(words.split('Sources:')[1].split('\n- ').length, 3);
  assert.match(answerCopy(message, 'markdown'), /\[Repair cafés are back · 0:04\]/);
});

test('in Markdown, a citation is a link where it is cited', () => {
  assert.equal(answerCopy(answer, 'markdown'), 'Start with [Repair cafés are back](https://example.com/repair), then rest.');
});

test("strangers' titles can't become Markdown, and only a plain web address becomes a link", () => {
  const hostile = { id: 'h', title: 'Fine](javascript:alert(1)) **loud** <img src=x>', sourceName: 'Someone [x]', url: 'javascript:alert(1)' };
  const copied = answerCopy({ role: 'assistant', text: 'See item:h.', citations: [hostile] }, 'markdown');
  assert.equal(copied, 'See Fine\\]\\(javascript:alert\\(1\\)\\) \\*\\*loud\\*\\* \\<img src=x\\>.');
  assert.doesNotMatch(copied, /\]\(javascript/);
  const text = answerCopy({ role: 'assistant', text: 'See item:h.', citations: [hostile] });
  assert.doesNotMatch(text, /javascript:alert\(1\)$/m, 'no address in the plain list either');
  assert.match(text, /^- Fine\]\(javascript:alert\(1\)\) \*\*loud\*\* <img src=x> \(Someone \[x\]\)$/m);

  const odd = { id: 'o', title: 'Odd', sourceName: 'S', url: 'https://example.com/a (b)/<c>' };
  assert.equal(answerCopy({ role: 'assistant', text: 'item:o', citations: [odd] }, 'markdown'), '[Odd](https://example.com/a%20%28b%29/%3Cc%3E)');
  assert.equal(answerCopy({ role: 'assistant', text: 'item:o', citations: [{ ...odd, url: 'https://user:secret@example.com/' }] }, 'markdown'), 'Odd', 'no credentials in a link');
  assert.equal(markdownText('a\nb   c'), 'a b c');
});

test("a card copies as the record of what was asked, never what it would run", () => {
  const card = {
    id: 'proposal-1', digest: 'digest-secret', level: 'one_click', title: 'Rename it to “Weekly”', changes: ['Rename it to “Weekly”.'],
    windowChange: { address: 'https://example.com/never-copied' }, afterReading: false, expiresAt: '2026-11-05T00:00:00Z',
  };
  const message = { role: 'assistant', text: 'Done that.', citations: [], cards: [{ title: card.title, changes: card.changes, state: 'applied', outcome: null }] };
  for (const format of ['text', 'markdown']) {
    const copied = chatCopy({ title: 'Names', agent: 'Claude Code' }, [{ role: 'user', text: 'Rename it' }, message], format);
    assert.doesNotMatch(copied, /proposal-1|digest-secret|never-copied/);
    assert.match(copied, /Weekly/);
    assert.match(copied, /Done\./);
  }
  assert.equal(answerCopy(message), 'Done that.\n\nAsked: Rename it to “Weekly”?\n- Rename it to “Weekly”.\nAnswer: Done.');
  assert.match(answerCopy({ ...message, cards: [{ ...message.cards[0], state: 'failed', outcome: 'That chat is gone.' }] }), /Answer: That chat is gone\.$/);
  assert.match(answerCopy({ ...message, cards: [{ ...message.cards[0], state: 'open' }] }), /Answer: Not answered\.$/);
});

test('a whole chat says who said each part, in order', () => {
  const messages = [{ role: 'user', text: 'What is new?', citations: [] }, answer, { role: 'user', text: '  ', citations: [] }, { role: 'assistant', text: '', citations: [], error: 'The agent stopped before finishing.' }];
  assert.equal(chatCopy({ title: 'Morning', agent: 'Codex' }, messages, 'text'), [
    'Morning', '',
    'You:', 'What is new?', '',
    'Codex:', 'Start with Repair cafés are back, then rest.', '', 'Sources:', '- Repair cafés are back (Slow Rivers): https://example.com/repair', '',
    'Codex:', 'The agent stopped before finishing.', '',
  ].join('\n'));
  assert.equal(chatCopy({ title: 'Morning #1', agent: 'Codex' }, messages.slice(0, 2), 'markdown'), [
    '# Morning \\#1', '',
    '**You**', '', 'What is new?', '',
    '**Codex**', '', 'Start with [Repair cafés are back](https://example.com/repair), then rest.', '',
  ].join('\n'));
});

test('Markdown citation links [Label](item:ID) copy cleanly without double-wrapping', () => {
  const msg = {
    role: 'assistant',
    text: 'Read [Local Story](item:story-1) now.',
    citations: [{ id: 'story-1', title: 'Repair cafés are back', sourceName: 'Slow Rivers', url: 'https://example.com/repair' }],
  };
  assert.equal(answerCopy(msg, 'markdown'), 'Read [Local Story](https://example.com/repair) now.');
  assert.equal(answerCopy(msg, 'text'), 'Read Local Story now.\n\nSources:\n- Repair cafés are back (Slow Rivers): https://example.com/repair');
});
