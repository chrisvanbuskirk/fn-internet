import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FONT_STACKS } from '../ui/src/lib/palettes.ts';
import { READER_FALLBACK, READER_GIVE_UP_MS, acceptPage, afterAutoAnswer, chooseReadingMode, declinePage, forgetDeclined, onReadingModeChange, pageDeclined, readerLook, readingModeOn } from '../ui/src/lib/reading-mode.ts';
import { searchSettings } from '../ui/src/lib/settings-nav.ts';
import { READER_FOLDER, readerScript } from '../scripts/reader-script.mjs';

const css = readFileSync(new URL('../ui/src/styles/app.css', import.meta.url), 'utf8');
const readerJs = readFileSync(`${READER_FOLDER}/reader.js`, 'utf8');
const block = selector => css.slice(css.indexOf(`${selector} {`), css.indexOf('}', css.indexOf(`${selector} {`)));
const token = (text, name) => new RegExp(`${name}:\\s*([^;]+);`).exec(text)?.[1].trim();
const constants = () => vm.runInNewContext(`${readerJs};({ READER_FONTS, READER_MONO, READER_POLICY, READER_DROP, READER_KEEP, READER_AS_DIV, wellFormed })`);

test('pages open as they are unless the person turns reading mode on', () => {
  assert.equal(readingModeOn(), false);
  const heard = [];
  const stop = onReadingModeChange(on => heard.push(on));
  chooseReadingMode(true);
  assert.equal(readingModeOn(), true);
  chooseReadingMode(false);
  stop();
  chooseReadingMode(true);
  assert.deepEqual(heard, [true, false]);
  chooseReadingMode(false);
});

test('reading mode follows the window\'s colors, font, and text size, and sends the shell only plain colors', () => {
  const tokens = { '--bg': ' #FBF8F1', '--text': '#0d0d0d', '--text-2': '#5d5d5d', '--tint': '#9a4a0c', '--sunk': '#ece6d8' };
  assert.deepEqual(readerLook(name => tokens[name] ?? '', 'serif', 125, false), { background: '#fbf8f1', text: '#0d0d0d', muted: '#5d5d5d', link: '#9a4a0c', sunk: '#ece6d8', font: 'serif', size: 125, dark: false });
  // A token that isn't a plain color, such as one a later stylesheet writes another way, falls back to the app's own.
  const odd = { '--bg': 'rgb(0 0 0)', '--text': 'var(--x)', '--text-2': '', '--tint': '#12345', '--sunk': 'red' };
  assert.deepEqual(readerLook(name => odd[name] ?? '', 'system', 100, true), { ...READER_FALLBACK.dark, font: 'system', size: 100, dark: true });
  assert.equal(readerLook(() => '', 'mono', 1000, false).size, 300);
  assert.equal(readerLook(() => '', 'mono', 10, false).size, 50);
});

test('the fallback colors are the app\'s own, in the window and in the reader', () => {
  const names = { background: '--bg', text: '--text', muted: '--text-2', link: '--tint', sunk: '--sunk' };
  const modes = { light: block(':root'), dark: block(':root[data-theme="dark"]') };
  for (const [mode, text] of Object.entries(modes)) {
    for (const [field, name] of Object.entries(names)) assert.equal(READER_FALLBACK[mode][field], token(text, name), `${mode} ${name}`);
  }
  for (const field of Object.keys(names)) {
    const written = new RegExp(`color\\(look\\.${field}, dark \\? "(#[0-9a-f]{6})" : "(#[0-9a-f]{6})"\\)`).exec(readerJs);
    assert.ok(written, `reader.js falls back for ${field}`);
    assert.deepEqual([written[1], written[2]], [READER_FALLBACK.dark[field], READER_FALLBACK.light[field]], field);
  }
});

test('the reader\'s fonts are the window\'s fonts', () => {
  const { READER_FONTS, READER_MONO } = constants();
  assert.deepEqual(Object.keys(READER_FONTS).sort(), ['mono', 'rounded', 'serif', 'system']);
  for (const [id, stack] of Object.entries(FONT_STACKS)) assert.equal(READER_FONTS[id], stack, id);
  assert.equal(READER_FONTS.system, token(block(':root'), '--sans'));
  assert.equal(READER_MONO, token(block(':root'), '--mono'));
});

test('the article is drawn without anything that runs, and its document loads only pictures', () => {
  const { READER_POLICY, READER_DROP, READER_KEEP, READER_AS_DIV } = constants();
  assert.equal(READER_POLICY, "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
  for (const name of ['script', 'style', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'svg', 'math', 'template', 'link', 'meta', 'base', 'video', 'audio', 'canvas', 'dialog']) {
    assert.ok(READER_DROP[name], `${name} goes`);
    assert.ok(!READER_KEEP[name] && !READER_AS_DIV[name], `${name} is never kept`);
  }
  for (const name of Object.keys(READER_KEEP)) assert.ok(!READER_DROP[name], `${name} is kept and dropped`);
});

test('reading mode\'s script is one function that only reads, answers with a number or a document, and leaves nothing on the page', () => {
  const run = (call, document, location = { href: 'https://example.com/story' }) => {
    const context = vm.createContext({ window: {}, document, location, Symbol, JSON, Object, URL });
    const answer = vm.runInContext(readerScript(call), context);
    return { answer, leaked: Object.keys(context).filter(name => !['window', 'document', 'location', 'Symbol', 'JSON', 'Object', 'URL'].includes(name)) };
  };
  // Showing and hiding happen in the shell now, never in the page.
  assert.deepEqual(run({ action: 'show', expected: 'https://example.com/story' }, {}), { answer: 0, leaked: [] });
  assert.deepEqual(run({ action: 'hide', expected: 'https://example.com/story' }, {}), { answer: 0, leaked: [] });
  // Another page is still there while the next one starts, and a page still loading isn't read yet.
  assert.deepEqual(run({ action: 'read', expected: 'https://example.com/next', look: {}, auto: true }, { readyState: 'complete' }), { answer: 2, leaked: [] });
  assert.equal(run({ action: 'read', expected: 'https://example.com/story#part-2', look: {}, auto: true }, { readyState: 'loading' }).answer, 2);
  // Anything the page breaks along the way is still a number.
  assert.equal(run({ action: 'read', expected: 'https://example.com/story', look: {}, auto: false }, { readyState: 'complete' }).answer, 0);
  assert.equal(run({ action: 'unknown' }, {}).answer, 0);
  assert.equal(run(null, {}).answer, 0);
});

test('the document reading mode answers with can always be written as JSON', () => {
  const { wellFormed } = constants();
  assert.equal(wellFormed('plain words'), 'plain words');
  assert.equal(wellFormed('a \u{1F600} face'), 'a \u{1F600} face', 'a whole pair stays');
  assert.equal(wellFormed('half \uD83D of one'), 'half \uFFFD of one');
  assert.equal(wellFormed('the other \uDE00 half'), 'the other \uFFFD half');
  assert.equal(wellFormed('backwards \uDE00\uD83D'), 'backwards \uFFFD\uFFFD');
  assert.equal(wellFormed('at the end \uD83D'), 'at the end \uFFFD');
  for (const value of ['half \uD83D of one', 'x\uDFFF', '\uD800\uD800\uDC00']) {
    const clean = wellFormed(value);
    assert.equal(clean.isWellFormed(), true, JSON.stringify(value));
  }
});

test('the article\'s words leave out NULs, which mark where its document starts, and stop at a limit', () => {
  const { wellFormed } = constants();
  assert.equal(wellFormed('one\u0000two\u0000'), 'onetwo');
  assert.equal(wellFormed('a long line', 6), 'a long');
  assert.equal(wellFormed('ab\u{1F600}', 3), 'ab\u{1F600}', 'a pair at the limit stays whole');
  assert.equal(wellFormed({ length: 1e9 }, 10), '', 'only text is answered');
});

test('reading mode reads aloud its title, then a line for each paragraph, without code, pictures, or captions', () => {
  // A copy of an article as reading mode builds it, with only what the walk uses.
  const text = value => ({ nodeType: 3, nodeValue: value });
  const element = (localName, ...children) => {
    const node = { nodeType: 1, localName, firstChild: children[0] ?? null };
    children.forEach((child, index) => { child.nextSibling = children[index + 1] ?? null; });
    return node;
  };
  const body = element('div',
    element('p', text('The ferry left '), element('em', text('at seven')), text(', as   it always does.')),
    element('h2', text('What came next')),
    element('figure', element('img'), element('figcaption', text('A caption'))),
    element('pre', element('code', text('let x = 1;'))),
    element('ul', element('li', text('One')), element('li', text('Two'), element('br'), text('lines'))),
    element('div', text('   ')),
    text('Words straight in the article.'),
  );
  const spoken = vm.runInNewContext(`${readerJs};spokenText("A title", body)`, { body });
  assert.equal(spoken, ['A title', 'The ferry left at seven, as it always does.', 'What came next', 'One', 'Two', 'lines', 'Words straight in the article.'].join('\n'));
  assert.equal(vm.runInNewContext(`${readerJs};spokenText("", body)`, { body: element('div') }), '');
});

test('a page that asks for its ads first is left as it is', () => {
  const asks = words => vm.runInNewContext(`${readerJs};asksForAds()`, { document: { body: { innerText: words } } });
  for (const wall of ['Please allow ads on this site', 'Allow Ads to Continue', 'Please disable your ad blocker to continue reading.', 'Adblock detected', 'It looks like you are using an ad blocker.', 'Turn off your adblocker and refresh the page']) {
    assert.equal(asks(wall), true, wall);
  }
  for (const words of ['The ferry left at seven.', 'He was allowed to adapt the play.', 'I admire your address.']) assert.equal(asks(words), false, words);
  // A long article about ad blockers is an article.
  assert.equal(asks(`How to turn off your ad blocker for one site. ${'Here is how it works. '.repeat(200)}`), false);
});

test('what to do with each answer while a page opens in reading mode', () => {
  assert.equal(afterAutoAnswer('shown', true, 0), 'done');
  assert.equal(afterAutoAnswer('hidden', false, 0), 'done');
  assert.equal(afterAutoAnswer('asksFirst', true, 0), 'done', 'the person answers the page, then asks again');
  assert.equal(afterAutoAnswer('noArticle', true, 500), 'whenLoaded', 'a page built by its scripts may have its article once it has loaded');
  assert.equal(afterAutoAnswer('noArticle', false, 500), 'done');
  assert.equal(afterAutoAnswer('notReady', true, 500), 'again');
  assert.equal(afterAutoAnswer('notReady', false, READER_GIVE_UP_MS), 'done');
});

test('a page the person switched back to stays as it is until the page closes', () => {
  declinePage('https://example.com/story#top');
  assert.equal(pageDeclined('https://example.com/story'), true);
  assert.equal(pageDeclined('https://example.com/story#comments'), true);
  assert.equal(pageDeclined('https://example.com/other'), false);
  acceptPage('https://example.com/story');
  assert.equal(pageDeclined('https://example.com/story'), false);
  declinePage('https://example.com/story');
  forgetDeclined();
  assert.equal(pageDeclined('https://example.com/story'), false);
});

test('Settings search finds reading mode by the words people use for it', () => {
  for (const query of ['reading mode', 'reader view', 'reader mode', 'block ads']) assert.equal(searchSettings(query)[0]?.anchor, 'settings-pages', query);
});
