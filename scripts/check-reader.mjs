// By hand: runs reading mode's script on made-up pages in a real browser, the same script the shell runs in the page
// pane, and checks what it answers with, what it leaves out, what it would read aloud, and that it never changes the
// page. Then it shows the answer the way reading mode's own view does, with the shell's policy, and checks that nothing
// in it runs. It needs
// Playwright and a browser it can start, which this repository doesn't install: run it where `require('playwright')`
// works, or with PLAYWRIGHT pointing at the package. It talks only to a listener on 127.0.0.1 and reads no library.
//
//   node scripts/check-reader.mjs                 every check, in Chromium
//   node scripts/check-reader.mjs --shots DIR     the same, and a picture of reading mode in light and dark in DIR
//
// Exits 1 if any check fails.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { READER_FOLDER, readerScript } from './reader-script.mjs';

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

// A page that breaks what it can before the script runs, and puts half a character and a NUL in its words. The answer
// still has to be a number or an article that can be written as JSON, with only its own NUL.
const HOSTILE = ARTICLE.replace('<script>', `<script>
  JSON.stringify = () => new Date();
  String.prototype.toWellFormed = function () { return '\\uD800'; };
  String.prototype.isWellFormed = () => true;
  window.MutationObserver = function () { throw new Error('no'); };
  Object.defineProperty(document, 'readyState', { get: () => 'complete' });
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelector('.byline').append('\\uD83D');
    document.querySelector('p').append('\\u0000');
  });
</script><script>`);

// A page that watches its own ads, as some sites do, and puts up a wall in place of the article once they're gone.
const WATCHED = ARTICLE.replace('<script>', `<script>
  window.addEventListener('load', () => setInterval(() => {
    const slot = document.getElementById('ad-slot');
    if (slot && slot.isConnected && slot.offsetHeight > 0) return;
    const wall = document.createElement('html');
    wall.innerHTML = '<body><h1 id="wall">Please allow ads on this site</h1></body>';
    document.replaceChild(wall, document.documentElement);
  }, 100));
</script><script>`);

// The same page after its wall went up, and one with its article behind a box that asks first.
const WALLED = `<!doctype html><html><head><title>Harbour Notes</title></head><body><p>Back to previous page</p>
<h1>Please allow ads on this site</h1><p>Our site is supported by ads. Please consider allowing ads on this site so that we
can continue to provide quality content.</p><button>Allow Ads to Continue</button></body></html>`;
const ASKING = ARTICLE.replace('</body>', `<div style="position:fixed;inset:10% 15%;background:#fff;z-index:99999;padding:2em">
<h2>We value your privacy</h2><p>We and our partners use cookies.</p><button>Accept all</button></div></body>`);
// An article that is about ad blockers is still an article.
const ABOUT_ADS = ARTICLE.replace("<h1>The seven o'clock ferry</h1>", "<h1>How to turn off your ad blocker for one site</h1>");

// What reading mode's view goes out with, as the shell sends it. Read from the shell, so the two can't drift apart.
const POLICY = readFileSync(join(READER_FOLDER, '..', 'src', 'browser.rs'), 'utf8')
  .match(/const READER_POLICY: &str = "([^"]+)";/)[1].replace(/\\\n\s*/g, '');

/** The document reading mode's view shows, at `/reader-view`. */
let shown = '';
/** How often anything asked for the made-up ad. */
let adRequests = 0;
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/ad.html') adRequests += 1;
  if (url.pathname.startsWith('/pictures/')) { response.writeHead(200, { 'content-type': 'image/png' }); response.end(PNG); return; }
  if (url.pathname === '/reader-view') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': POLICY, 'referrer-policy': 'no-referrer' });
    response.end(shown);
    return;
  }
  const pages = { '/story': ARTICLE, '/home': HOME, '/hostile': HOSTILE, '/watched': WATCHED, '/walled': WALLED, '/asking': ASKING, '/about-ads': ABOUT_ADS, '/ad.html': '<p>AD</p>' };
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
const read = (page, path, look = LIGHT, auto = false) => run(page, { action: 'read', expected: `${base}${path}`, look, auto });
const snapshot = page => page.evaluate(() => ({ html: document.documentElement.outerHTML, y: window.scrollY, globals: Object.keys(window).length }));
// An article is its words to read aloud, a NUL, and its document, as the shell splits it.
const article = answer => {
  if (typeof answer !== 'string' || !answer.includes('\u0000')) return null;
  const at = answer.indexOf('\u0000');
  const document = answer.slice(at + 1);
  return document.startsWith('<!DOCTYPE html>') ? { spoken: answer.slice(0, at), document } : null;
};
const isDocument = answer => article(answer) !== null;
const documentOf = answer => article(answer)?.document ?? String(answer);

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await page.goto(`${base}/story`);
  await page.waitForTimeout(500);
  await page.evaluate(() => window.scrollTo(0, 200));
  const before = await snapshot(page);
  // The made-up page sets off its own alerts as it loads. Only what happens after reading mode counts.
  dialogs.length = 0;

  check('not ready for another page', await run(page, { action: 'read', expected: `${base}/other`, look: LIGHT, auto: true }) === 2);
  const answer = await read(page, '/story', LIGHT, true);
  check('answers with the article\'s words and document', isDocument(answer), String(answer).slice(0, 80));
  const html = documentOf(answer);
  const spoken = article(answer)?.spoken ?? '';
  const after = await snapshot(page);
  check('leaves the page exactly as it was', after.html === before.html && after.y === 200, `${after.html.length} vs ${before.html.length}, y ${after.y}`);
  check('adds nothing to the page\'s globals', after.globals === before.globals, 'Readability or reader.js leaked a global');
  check('policy allows pictures and nothing else', html.includes(`default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'`));
  for (const [name, gone] of [
    ['no scripts', /<script/i], ['no handlers', /\son[a-z]+=/i], ['no script links', /javascript:/i], ['no frames', /<iframe/i],
    ['no forms', /<form|<input|<button/i], ['no inline styles from the page', /style="color:red/i], ['no menus', /Sport</], ['no ads', /ADVERTISEMENT|SUBSCRIBE NOW/],
    ['no related stories', /Most popular|Another story/], ['no footer', /Copyright Harbour/], ['no svg', /<svg/i], ['no targets', /target=/i],
  ]) check(name, !gone.test(html), html.match(gone)?.[0]);
  check('leaves out what the page hides', !/Covers the harbour|>Close</.test(html), html.match(/Covers the harbour|>Close</)?.[0]);
  check('keeps the words', paragraphs.every(text => html.includes(text.slice(0, 60))));
  check('keeps the title and site', html.includes('The seven o\'clock ferry') && html.includes('Harbour Notes'));
  check('keeps the byline', html.includes('Wren Halloway'));
  check('pictures have whole addresses', html.includes(`src="${base}/pictures/ferry.png"`));
  check('lazy pictures load', html.includes(`${base}/pictures/lazy.png`));
  check('srcset is kept whole', html.includes(`${base}/pictures/large.png 1200w`));
  check('links keep their whole address', html.includes(`href="${base}/timetable"`));
  check('footnotes stay in reading mode', html.includes('href="#note-1"') && html.includes('id="note-1"'));
  check('code and tables stay', html.includes('<pre><code>07:00 depart') && html.includes('<td>Weekdays</td>'));
  check('follows the look', html.includes('#fbf8f1') && html.includes('ui-serif') && html.includes('font-size:18px'));
  check('a new look draws again', documentOf(await read(page, '/story', DARK)).includes('#1a1a1a'));
  check('no alerts ran in the page', dialogs.length === 0, dialogs.join(', '));
  check('reads aloud the title first', spoken.startsWith('The seven o\'clock ferry\n'), spoken.slice(0, 60));
  check('then each paragraph on a line of its own', paragraphs.every(text => spoken.split('\n').includes(text.replace(/\s+/g, ' ').trim())));
  check('and not its code, captions, ads, or what the page hides', !/07:00 depart|The ferry at the landing|ADVERTISEMENT|Covers the harbour|<|>/.test(spoken), spoken.match(/07:00 depart|The ferry at the landing|ADVERTISEMENT|Covers the harbour|<|>/)?.[0]);

  // Reading mode's own view, as the shell serves it.
  const view = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const viewDialogs = [];
  view.on('dialog', dialog => { viewDialogs.push(dialog.message()); void dialog.dismiss(); });
  shown = html;
  await view.goto(`${base}/reader-view`);
  await view.waitForTimeout(300);
  const drawn = await view.evaluate(() => ({ pictures: [...document.images].filter(image => image.complete && image.naturalWidth > 0).length, title: document.querySelector('h1')?.textContent }));
  check('pictures load in reading mode\'s view', drawn.pictures >= 2, JSON.stringify(drawn));
  check('it shows the title', drawn.title === 'The seven o\'clock ferry', drawn.title);
  // Even a document the page had a hand in runs nothing there.
  shown = html.replace('</body>', '<script>alert("script")</script><img src="x" onerror="alert(\'handler\')"><a id="js" href="javascript:alert(\'link\')">x</a><iframe src="/ad.html"></iframe></body>');
  adRequests = 0;
  await view.goto(`${base}/reader-view`);
  await view.click('#js').catch(() => {});
  await view.waitForTimeout(300);
  check('nothing runs in reading mode\'s view, whatever its document holds', viewDialogs.length === 0, viewDialogs.join(', '));
  check('and it loads no frames', adRequests === 0, `${adRequests} requests for the frame`);
  if (shots) {
    shown = documentOf(await read(page, '/story', DARK));
    await view.goto(`${base}/reader-view`);
    await view.waitForTimeout(300);
    await view.screenshot({ path: join(shots, 'reader-dark.png') });
    shown = html;
    await view.goto(`${base}/reader-view`);
    await view.waitForTimeout(300);
    await view.screenshot({ path: join(shots, 'reader-light.png') });
  }

  // A site that watches its own ads finds them where they were.
  await page.goto(`${base}/watched`);
  await page.waitForTimeout(400);
  check('a page that watches its ads gets read', isDocument(await read(page, '/watched')));
  await page.waitForTimeout(800);
  check('and never puts up its wall', await page.evaluate(() => !document.getElementById('wall') && Boolean(document.getElementById('ad-slot'))));

  await page.goto(`${base}/walled`);
  check('a page that asks for its ads first is left as it is', await read(page, '/walled', LIGHT, true) === 4);
  await page.goto(`${base}/asking`);
  check('so is one that puts a question in front of its article', await read(page, '/asking') === 4);
  await page.goto(`${base}/about-ads`);
  check('an article about ad blockers is still an article', isDocument(await read(page, '/about-ads')));

  await page.goto(`${base}/home`);
  const homeBefore = await snapshot(page);
  check('a page with no article answers that', await read(page, '/home', LIGHT, true) === 0);
  check('and is left alone', (await snapshot(page)).html === homeBefore.html);

  await page.goto(`${base}/hostile`);
  const hostile = await read(page, '/hostile');
  check('a page that breaks things still gets an answer that can be written as JSON', typeof hostile === 'number' || (typeof hostile === 'string' && hostile.isWellFormed() && !hostile.includes('\\uD83D')), typeof hostile);
  check('and still gets reading mode', isDocument(hostile), String(hostile).slice(0, 80));
  check('with one NUL, between its words and its document', typeof hostile === 'string' && hostile.split('\u0000').length === 2);
} finally {
  await browser.close();
  server.close();
}

process.stdout.write(failures.length ? `\n${failures.length} failed\n` : '\nAll passed\n');
process.exit(failures.length ? 1 : 0);
