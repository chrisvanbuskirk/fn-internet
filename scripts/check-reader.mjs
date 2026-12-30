// By hand: runs reading mode's script on made-up pages in a real browser, the same script the shell runs in the page
// pane, and checks what it shows and what it leaves out. It needs Playwright and a browser it can start, which this
// repository doesn't install: run it where `require('playwright')` works, or with PLAYWRIGHT pointing at the package.
// It talks only to a listener on 127.0.0.1 and reads no library.
//
//   node scripts/check-reader.mjs                 every check, in Chromium
//   node scripts/check-reader.mjs --shots DIR     the same, and a picture of reading mode in light and dark in DIR
//
// Exits 1 if any check fails.
import http from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readerScript } from './reader-script.mjs';

const args = process.argv.slice(2);
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;

const LIGHT = { background: '#fbf8f1', text: '#0d0d0d', muted: '#5d5d5d', link: '#9a4a0c', sunk: '#ece6d8', font: 'serif', size: 100, dark: false };
const DARK = { background: '#1a1a1a', text: '#ececec', muted: '#a3a3a3', link: '#6aa6ff', sunk: '#101010', font: 'system', size: 110, dark: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const paragraphs = [
  'The ferry left at seven, as it has every morning since the harbour was dredged, and the fog sat low over the water so that the far shore came and went like a thought you almost had.',
  'Nobody on the upper deck said much. A man in a yellow coat fed crusts to the gulls, a woman read a paperback with the cover folded back, and two children counted buoys until they lost count and started again.',
  'By the time the engines slowed for the landing the fog had lifted enough to show the town: the church, the bakery with its striped awning, the long grey wall of the old customs house where the timetable is still painted in letters a foot high.',
  'It is an ordinary crossing, and that is the point of it. Twenty minutes in which nothing is asked of you, and the only news is the weather.',
];

const ARTICLE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The seven o'clock ferry | Harbour Notes</title>
<meta property="og:site_name" content="Harbour Notes">
<style>.sticky{position:fixed;bottom:0;left:0;right:0;height:120px;background:red;z-index:2147483647}.author-card{display:none}</style>
<script>
  window.hijacked = 0;
  document.addEventListener('click', () => { window.hijacked += 1; }, true);
  window.addEventListener('load', () => setTimeout(() => {
    const late = document.createElement('div'); late.id = 'late-ad'; late.textContent = 'LATE AD'; document.body.appendChild(late);
    const style = document.createElement('style'); style.textContent = 'iframe{display:none!important}'; document.head.appendChild(style);
  }, 300));
</script></head>
<body>
<nav class="menu"><a href="/">Home</a> <a href="/news">News</a> <a href="/sport">Sport</a></nav>
<div id="ad-slot" class="ad-banner"><iframe src="/ad.html" width="728" height="90"></iframe>ADVERTISEMENT</div>
<main><article>
<h1>The seven o'clock ferry</h1>
<p class="byline">By Wren Halloway</p>
<div class="author-card"><a href="#">Close</a><ul><li>Covers the harbour and its boats.</li><li>Joined in 2019.</li></ul></div>
<figure><img src="/pictures/ferry.png" alt="The ferry in fog" width="1200" height="800"><figcaption>The ferry at the landing.</figcaption></figure>
${paragraphs.map(text => `<p>${text}</p>`).join('\n')}
<p>Timetables are on <a href="/timetable">the harbour page</a>, and there is a note at the end<a href="#note-1">1</a>.</p>
<p><img data-src="/pictures/lazy.png" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Gulls" class="lazy"></p>
<p><img src="/pictures/small.png" srcset="/pictures/small.png 400w, /pictures/large.png 1200w" alt="The customs house"></p>
<pre><code>07:00 depart
07:20 arrive</code></pre>
<table><tr><th>Day</th><th>First</th></tr><tr><td>Weekdays</td><td>07:00</td></tr></table>
<p onclick="alert(1)">A paragraph with a handler <span style="color:red" onmouseover="alert(2)">and a span</span>, <a href="javascript:alert(3)">a script link</a>, and <img src="x" onerror="alert(4)"> a broken picture.</p>
<script>document.write('<p>written by a script inside the article</p>')</script>
<svg><script>alert(5)</script></svg>
<form action="/subscribe"><input name="email" value="you@example.com"><button>Subscribe</button></form>
<p id="note-1">1. The customs house has been a museum since 1987.</p>
</article></main>
<aside class="related-stories"><h2>Most popular</h2><ul><li><a href="/a">Another story</a></li></ul></aside>
<div class="sticky">SUBSCRIBE NOW</div>
<footer>Copyright Harbour Notes</footer>
</body></html>`;

const HOME = `<!doctype html><html><head><title>Harbour Notes</title></head><body>
<nav><a href="/">Home</a></nav><h1>Harbour Notes</h1>
<ul>${Array.from({ length: 30 }, (_, n) => `<li><a href="/story/${n}">Story number ${n}</a></li>`).join('')}</ul>
<footer>Copyright</footer></body></html>`;

// A page that breaks what it can before the script runs. The answer still has to be a number.
const HOSTILE = ARTICLE.replace('<script>', `<script>
  JSON.stringify = () => new Date();
  window.MutationObserver = function () { throw new Error('no'); };
  Object.defineProperty(document, 'readyState', { get: () => 'complete' });
</script><script>`);

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/pictures/')) { response.writeHead(200, { 'content-type': 'image/png' }); response.end(PNG); return; }
  const pages = { '/story': ARTICLE, '/home': HOME, '/hostile': HOSTILE, '/ad.html': '<p>AD</p>' };
  const body = pages[url.pathname];
  response.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  response.end(body ?? 'not found');
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;

let playwright;
try {
  const require = createRequire(import.meta.url);
  playwright = require(process.env.PLAYWRIGHT ?? 'playwright');
} catch {
  console.error('This check needs Playwright, which this repository does not install.');
  process.exit(2);
}

const failures = [];
const check = (name, ok, detail) => {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? `: ${detail}` : ''}\n`);
  if (!ok) failures.push(name);
};

const browser = await playwright.chromium.launch();
const run = (page, call) => page.evaluate(script => (0, eval)(script), readerScript(call));
const srcdoc = page => page.evaluate(() => document.querySelector('iframe')?.getAttribute('srcdoc') ?? '');
const readerFrame = page => page.frames().find(frame => frame.url() === 'about:srcdoc');

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await page.goto(`${base}/story`);
  const globalsBefore = await page.evaluate(() => Object.keys(window).length);
  await page.evaluate(() => window.scrollTo(0, 200));
  // The made-up page sets off its own alerts as it loads. Only what happens after reading mode counts.
  dialogs.length = 0;

  check('not ready for another page', await run(page, { action: 'show', expected: `${base}/other`, look: LIGHT, auto: true }) === 2);
  check('shows the article', await run(page, { action: 'show', expected: `${base}/story`, look: LIGHT, auto: true }) === 1);
  check('says it is showing', await run(page, { action: 'check' }) === 1);
  check('adds nothing to the page\'s globals', await page.evaluate(() => Object.keys(window).length) === globalsBefore, 'Readability or reader.js leaked a global');
  const frame = await page.evaluate(() => {
    const element = document.querySelector('iframe');
    return { sandbox: element?.getAttribute('sandbox'), only: document.body.children.length, topIsOurs: !document.getElementById('ad-slot') };
  });
  check('the frame runs no scripts', frame.sandbox === 'allow-top-navigation-by-user-activation', frame.sandbox);
  check('the page is put aside', frame.topIsOurs && frame.only === 1);
  const html = await srcdoc(page);
  check('policy allows pictures and nothing else', html.includes(`default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'`));
  for (const [name, gone] of [
    ['no scripts', /<script/i], ['no handlers', /\son[a-z]+=/i], ['no script links', /javascript:/i], ['no frames', /<iframe/i],
    ['no forms', /<form|<input|<button/i], ['no inline styles from the page', /style="color:red/i], ['no menus', /Sport</], ['no ads', /ADVERTISEMENT|SUBSCRIBE NOW/],
    ['no related stories', /Most popular|Another story/], ['no footer', /Copyright Harbour/], ['no svg', /<svg/i],
  ]) check(name, !gone.test(html), html.match(gone)?.[0]);
  check('leaves out what the page hides', !/Covers the harbour|>Close</.test(html), html.match(/Covers the harbour|>Close</)?.[0]);
  check('keeps the words', paragraphs.every(text => html.includes(text.slice(0, 60))));
  check('keeps the title and site', html.includes('The seven o\'clock ferry') && html.includes('Harbour Notes'));
  check('keeps the byline', html.includes('Wren Halloway'));
  check('pictures have whole addresses', html.includes(`src="${base}/pictures/ferry.png"`));
  check('lazy pictures load', html.includes(`${base}/pictures/lazy.png`));
  check('srcset is kept whole', html.includes(`${base}/pictures/large.png 1200w`));
  check('links go to the whole pane', html.includes(`href="${base}/timetable" target="_top"`));
  check('footnotes stay in the frame', html.includes('href="#note-1"') && html.includes('id="note-1"'));
  check('code and tables stay', html.includes('<pre><code>07:00 depart') && html.includes('<td>Weekdays</td>'));
  check('follows the look', html.includes('#fbf8f1') && html.includes('ui-serif') && html.includes('font-size:18px'));

  const reading = readerFrame(page);
  check('the frame loaded', Boolean(reading));
  if (reading) {
    const shown = await reading.evaluate(() => ({ pictures: [...document.images].filter(image => image.complete && image.naturalWidth > 0).length, scripts: document.scripts.length }));
    check('pictures load in the frame', shown.pictures >= 2, JSON.stringify(shown));
    await reading.click('p');
    check('a click in reading mode never reaches the page', await page.evaluate(() => window.hijacked) === 0);
  }
  await page.waitForTimeout(700);
  const after = await page.evaluate(() => ({ late: Boolean(document.getElementById('late-ad')), children: document.body.children.length, heads: document.head.children.length }));
  check('what the page adds later stays out of sight', !after.late && after.children === 1 && after.heads === 1, JSON.stringify(after));
  check('no alerts ran', dialogs.length === 0, dialogs.join(', '));

  check('a new look draws again', await run(page, { action: 'show', expected: `${base}/story`, look: DARK, auto: false }) === 1 && (await srcdoc(page)).includes('#1a1a1a'));
  check('and still leaves out what the page hides', !/Covers the harbour/.test(await srcdoc(page)));
  if (shots) {
    await page.setViewportSize({ width: 900, height: 900 });
    await page.screenshot({ path: join(shots, 'reader-dark.png') });
    await run(page, { action: 'show', expected: `${base}/story`, look: LIGHT, auto: false });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'reader-light.png') });
  }

  check('hides', await run(page, { action: 'hide' }) === 3);
  const restored = await page.evaluate(() => ({ ad: Boolean(document.getElementById('ad-slot')), y: window.scrollY, reader: Boolean(document.querySelector('iframe[sandbox]')) }));
  check('puts the page back where it was', restored.ad && !restored.reader && restored.y === 200, JSON.stringify(restored));
  check('says it is hidden', await run(page, { action: 'check' }) === 3);

  await page.goto(`${base}/home`);
  check('a page with no article stays as it is when opened', await run(page, { action: 'show', expected: `${base}/home`, look: LIGHT, auto: true }) === 0);
  check('and is left alone', await page.evaluate(() => !document.querySelector('iframe') && document.querySelectorAll('li').length === 30));

  await page.goto(`${base}/hostile`);
  const hostile = await run(page, { action: 'show', expected: `${base}/hostile`, look: LIGHT, auto: false });
  check('a page that breaks things still gets a number back', typeof hostile === 'number', String(hostile));
  check('and still gets reading mode', hostile === 1, String(hostile));
} finally {
  await browser.close();
  server.close();
}

process.stdout.write(failures.length ? `\n${failures.length} failed\n` : '\nAll passed\n');
process.exit(failures.length ? 1 : 0);
