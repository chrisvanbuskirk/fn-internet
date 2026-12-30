import assert from 'node:assert/strict';
import test from 'node:test';
import { onTurnEnded, settledMessages, storedWorkingLabel, turnEnded, unlinkedSearchLinks, workingLabel } from '../ui/src/lib/live-turn.ts';

test('each listener hears a turn end until it stops, and one that throws stops none of the others', () => {
  const heard = [];
  const stopFirst = onTurnEnded(() => heard.push('first'));
  const stopBroken = onTurnEnded(() => { throw new Error('broken'); });
  const stopLast = onTurnEnded(() => heard.push('last'));
  turnEnded();
  assert.deepEqual(heard, ['first', 'last']);
  stopFirst(); stopBroken(); stopLast();
  turnEnded();
  assert.deepEqual(heard, ['first', 'last'], 'nothing after stopping');
});

const user = text => ({ role: 'user', text });
const assistant = text => ({ role: 'assistant', text });
const running = question => ({ question, running: true, started: true });

test('a question being answered shows once, as the live copy', () => {
  const earlier = [user('First?'), assistant('Yes.')];
  assert.deepEqual(settledMessages([...earlier, user('Second?')], [running('Second?')]), earlier);
  assert.deepEqual(settledMessages([...earlier, user('Second?'), assistant('Partly wri')], [running('Second?')]), earlier, 'and so does its answer so far');
  assert.deepEqual(settledMessages([...earlier, user(' Second? ')], [running('Second?')]), earlier);
});

test('it stays hidden from when the turn begins until the stored record takes over', () => {
  const stored = [user('Second?'), assistant('Done.')];
  assert.deepEqual(settledMessages([user('Second?')], [{ question: 'Second?', running: true, started: false }]), [], 'stored before the window hears it started');
  assert.deepEqual(settledMessages(stored, [{ question: 'Second?', running: true, started: false }]), stored, 'asked again, so the answer on record is from last time');
  assert.deepEqual(settledMessages(stored, [{ question: 'Second?', running: false, started: true }]), [], 'finished, and not yet cleared');
  assert.deepEqual(settledMessages(stored, []), stored);
});

test('anything else in the record stays', () => {
  const stored = [user('First?'), assistant('Yes.')];
  assert.equal(settledMessages(stored, []), stored);
  assert.deepEqual(settledMessages(stored, [running('Not stored yet?')]), stored);
  assert.deepEqual(settledMessages(stored, [{ question: 'First?', running: false, started: false }]), stored, 'a question that never started, even with the same words');
  assert.deepEqual(settledMessages([], [running('Anything?')]), []);
});

test('two turns on screen at once both come out', () => {
  const stored = [user('One?'), assistant('A.'), user('Two?'), assistant('B.'), user('Three?')];
  assert.deepEqual(settledMessages(stored, [{ question: 'Two?', running: false, started: true }, running('Three?')]), [user('One?'), assistant('A.')]);
});

test('it says what the agent is doing, in plain words', () => {
  assert.equal(workingLabel(null), 'Working');
  assert.equal(workingLabel('home_shapes'), 'Working on the page');
  assert.equal(workingLabel('home_publish'), 'Changing the page');
  assert.equal(workingLabel('item_read'), 'Reading your library');
  assert.equal(workingLabel('page_read'), 'Reading a page');
  assert.equal(workingLabel('suggest_sources'), 'Preparing source suggestions');
  assert.equal(workingLabel('unknown'), 'Working');
});

test('storedWorkingLabel reports summarizing progress instead of stale search labels', () => {
  assert.equal(
    storedWorkingLabel({
      text: '',
      tools: [{ name: 'web_search', status: 'ok' }],
      links: [{ url: 'https://a.example/1' }, { url: 'https://b.example/2' }],
    }),
    'Found 2 results, summarizing',
  );
  assert.equal(
    storedWorkingLabel({
      text: '',
      tools: [{ name: 'web_search', status: 'ok' }],
      links: [],
    }),
    'Summarizing search results',
  );
  assert.equal(
    storedWorkingLabel({
      text: 'Summary in progress',
      tools: [{ name: 'web_search', status: 'ok' }],
      links: [{ url: 'https://a.example/1' }],
    }),
    'Writing summary',
  );
  assert.equal(
    storedWorkingLabel({
      text: '',
      tools: [{ name: 'web_search', status: 'ok' }, { name: 'suggest_sources', status: 'ok' }],
      links: [{ url: 'https://a.example/1' }],
    }),
    'Preparing source suggestions',
  );
  assert.equal(
    storedWorkingLabel({
      text: 'Partial reply',
      tools: [{ name: 'item_read', status: 'ok' }],
    }),
    'Writing answer',
  );
});

test('unlinkedSearchLinks excludes feed rows and links already cited inline while keeping unlinked results', () => {
  const links = [
    { title: 'AP Story', url: 'https://apnews.com/article/1' },
    { title: 'Axios Report', url: 'https://www.axios.com/2026/12/26/story' },
    { title: 'Unmentioned Piece', url: 'https://example.org/other' },
    { title: 'Feed Link', url: 'https://example.org/feed.xml' },
  ];
  const feeds = [{ title: 'Example Feed', url: 'https://example.org/feed.xml' }];
  const text = [
    '- [AP Story](https://apnews.com/article/1)',
    '- See also https://www.axios.com/2026/12/26/story.',
    '- Inside code: `https://example.org/other`',
  ].join('\n');

  const result = unlinkedSearchLinks(links, feeds, text);
  assert.equal(result.inlineCount, 2);
  assert.deepEqual(result.items, [{ title: 'Unmentioned Piece', url: 'https://example.org/other' }]);

  const allLinked = unlinkedSearchLinks(links.slice(0, 2), undefined, text);
  assert.equal(allLinked.inlineCount, 2);
  assert.deepEqual(allLinked.items, []);

  const noneLinked = unlinkedSearchLinks(links.slice(0, 2), undefined, 'Plain narrative summary with no URLs.');
  assert.equal(noneLinked.inlineCount, 0);
  assert.deepEqual(noneLinked.items, links.slice(0, 2));
});

test('storedWorkingLabel never claims Searching the web when web_search is pending, refused, or errored', () => {
  // The card can be answered at once, so the turn isn't waiting on anyone: the model is writing its last words.
  assert.equal(storedWorkingLabel({ text: '', tools: [{ name: 'web_search', status: 'pending' }] }), 'Finishing the answer');
  assert.equal(storedWorkingLabel({ text: '', tools: [{ name: 'web_search', status: 'refused' }] }), 'Working');
  assert.equal(storedWorkingLabel({ text: '', tools: [{ name: 'web_search', status: 'error' }] }), 'Working');
});

test('unlinkedSearchLinks matches AnswerText parser on balanced parens, underscores in URLs, bold link labels, and unclosed code fences', () => {
  const wiki = { title: 'Kwanzaa (holiday)', url: 'https://en.wikipedia.org/wiki/Kwanzaa_(holiday)' };
  const underscored = { title: 'Special Article', url: 'https://example.org/a/_special_/more' };
  const boldLabeled = { title: 'Bold Story', url: 'https://example.org/bold-story' };
  const inUnclosedFence = { title: 'Fenced URL', url: 'https://example.org/fenced' };
  const text = [
    '- [Kwanzaa](https://en.wikipedia.org/wiki/Kwanzaa_(holiday))',
    '- See https://example.org/a/_special_/more for details.',
    '- [**Bold Story**](https://example.org/bold-story)',
    '```',
    'https://example.org/fenced',
  ].join('\n');

  const result = unlinkedSearchLinks([wiki, underscored, boldLabeled, inUnclosedFence], undefined, text);
  assert.equal(result.inlineCount, 3, 'all three prose URLs match AnswerText inline rendering');
  assert.deepEqual(result.items, [inUnclosedFence], 'URL inside unclosed code fence stays in SearchLinks instead of vanishing');

  // Pending search card after an earlier succeeded web_search reports the answer finishing, not a search.
  assert.equal(
    storedWorkingLabel({
      text: '',
      tools: [{ name: 'web_search', status: 'ok' }, { name: 'web_search', status: 'pending' }],
      links: [boldLabeled],
    }),
    'Finishing the answer',
  );

  // Citation link whose label happens to be a verified URL keeps that web link visible in SearchLinks.
  const citeLabelResult = unlinkedSearchLinks(
    [boldLabeled],
    undefined,
    'See [https://example.org/bold-story](item:11111111).',
    [{ id: '11111111' }],
  );
  assert.equal(citeLabelResult.inlineCount, 0);
  assert.deepEqual(citeLabelResult.items, [boldLabeled]);
});
